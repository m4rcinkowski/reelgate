import { spawn } from 'node:child_process';
import type { AppConfig } from './config';
import { HttpError } from './errors';
import { isAllowedMediaUrl, fetchUpstreamRange, UpstreamHttpError } from './upstream';
import {
  baseMime,
  selectMedia,
  trackExpiryFromUrl,
  usableRange,
  type YTFormat,
  type YTPlayerResponse,
} from './youtube';

const MAX_STDOUT_BYTES = 16 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
const EXTRACT_TIMEOUT_MS = 45_000;
const COMMENTS_TIMEOUT_MS = 60_000;
const PROBE_PREFIXES = [65_535, 1_048_575];

interface YtDlpFormat {
  format_id?: unknown;
  url?: unknown;
  ext?: unknown;
  protocol?: unknown;
  vcodec?: unknown;
  acodec?: unknown;
  width?: unknown;
  height?: unknown;
  fps?: unknown;
  tbr?: unknown;
  vbr?: unknown;
  abr?: unknown;
  asr?: unknown;
  audio_channels?: unknown;
  filesize?: unknown;
  filesize_approx?: unknown;
}

interface YtDlpComment {
  author?: unknown;
  text?: unknown;
}

interface YtDlpInfo {
  id?: unknown;
  title?: unknown;
  description?: unknown;
  uploader?: unknown;
  channel?: unknown;
  duration?: unknown;
  is_live?: unknown;
  live_status?: unknown;
  formats?: YtDlpFormat[];
  comments?: YtDlpComment[];
}

interface ExtractionEntry {
  player: YTPlayerResponse;
  fetchedAt: number;
  expiresAt: number;
}

class YtDlpError extends Error {
  readonly exitCode: number | null;
  readonly stderr: string;
  readonly timedOut: boolean;

  constructor(message: string, options: { exitCode?: number | null; stderr?: string; timedOut?: boolean } = {}) {
    super(message);
    this.name = 'YtDlpError';
    this.exitCode = options.exitCode ?? null;
    this.stderr = options.stderr ?? '';
    this.timedOut = Boolean(options.timedOut);
  }
}

const extractionCache = new Map<string, ExtractionEntry>();
const extractionInFlight = new Map<string, Promise<ExtractionEntry>>();

function runYtDlp(
  cfg: AppConfig,
  extraArgs: string[],
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const args = [
      '--no-config',
      '--no-playlist',
      '--no-progress',
      '--no-warnings',
      '--skip-download',
      '--dump-single-json',
      '--socket-timeout',
      '20',
      '--retries',
      '2',
    ];
    if (cfg.denoPath) args.push('--js-runtimes', `deno:${cfg.denoPath}`);
    args.push(...extraArgs);

    let settled = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    const child = spawn(cfg.ytDlpPath, args, {
      cwd: cfg.dataDir,
      env: { ...process.env, HOME: cfg.dataDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const finish = (err?: YtDlpError, value?: { stdout: string; stderr: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(value!);
    };

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(
        new YtDlpError('yt-dlp timed out', {
          timedOut: true,
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
          exitCode: null,
        }),
      );
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      if (settled) return;
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        child.kill('SIGKILL');
        finish(new YtDlpError('yt-dlp output exceeded the size limit', { stderr: Buffer.concat(stderrChunks).toString('utf8') }));
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (settled || stderrBytes >= MAX_STDERR_BYTES) return;
      const remaining = MAX_STDERR_BYTES - stderrBytes;
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      stderrBytes += slice.length;
      stderrChunks.push(slice);
    });

    child.on('error', (err) => {
      finish(new YtDlpError(`failed to start yt-dlp: ${err.message}`));
    });

    child.on('close', (code) => {
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      if (code !== 0) {
        finish(new YtDlpError(`yt-dlp exited with code ${code ?? 'unknown'}`, { exitCode: code, stderr }));
        return;
      }
      finish(undefined, { stdout: Buffer.concat(stdoutChunks).toString('utf8'), stderr });
    });
  });
}

function numeric(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function sanitizeCodec(value: string): string {
  return value.replace(/["<>\\]/g, '').trim();
}

function buildMimeType(format: YtDlpFormat, container: 'mp4' | 'webm', hasVideo: boolean, hasAudio: boolean, vcodec: string, acodec: string): string {
  if (hasVideo && hasAudio) return `video/${container}; codecs="${vcodec}, ${acodec}"`;
  if (hasVideo) return `video/${container}; codecs="${vcodec}"`;
  return `audio/${container}; codecs="${acodec}"`;
}

function mapFormat(cfg: AppConfig, raw: YtDlpFormat, durationMs: number | undefined): { adaptive: boolean; format: YTFormat } | null {
  if (typeof raw.format_id !== 'string' || !/^\d+$/.test(raw.format_id)) return null;
  const itag = Number.parseInt(raw.format_id, 10);
  if (!Number.isSafeInteger(itag) || itag <= 0) return null;
  if (typeof raw.url !== 'string' || raw.url.length === 0) return null;
  if (raw.protocol !== 'https') return null;
  if (!isAllowedMediaUrl(raw.url, cfg)) return null;

  const vcodec = sanitizeCodec(typeof raw.vcodec === 'string' ? raw.vcodec : '');
  const acodec = sanitizeCodec(typeof raw.acodec === 'string' ? raw.acodec : '');
  const hasVideo = vcodec !== '' && vcodec !== 'none';
  const hasAudio = acodec !== '' && acodec !== 'none';
  if (!hasVideo && !hasAudio) return null;

  const ext = typeof raw.ext === 'string' ? raw.ext.toLowerCase() : '';
  const container: 'mp4' | 'webm' | null = ext === 'webm' ? 'webm' : ext === 'mp4' || ext === 'm4a' ? 'mp4' : null;
  if (!container) return null;
  if (hasVideo && container !== 'mp4' && container !== 'webm') return null;
  if (hasAudio && !hasVideo && container !== 'webm' && container !== 'mp4') return null;

  const tbr = numeric(raw.tbr) ?? numeric(raw.vbr) ?? numeric(raw.abr);
  const size = numeric(raw.filesize) ?? numeric(raw.filesize_approx);
  const format: YTFormat = {
    itag,
    url: raw.url,
    mimeType: buildMimeType(raw, container, hasVideo, hasAudio, vcodec || 'none', acodec || 'none'),
    bitrate: tbr !== undefined && tbr > 0 ? Math.round(tbr * 1000) : undefined,
    width: numeric(raw.width),
    height: numeric(raw.height),
    fps: numeric(raw.fps),
    contentLength: size !== undefined && size > 0 ? String(Math.round(size)) : undefined,
    approxDurationMs: durationMs !== undefined ? String(Math.round(durationMs)) : undefined,
    audioSampleRate: numeric(raw.asr) !== undefined ? String(Math.round(numeric(raw.asr)!)) : undefined,
    audioChannels: numeric(raw.audio_channels),
  };
  return { adaptive: !(hasVideo && hasAudio), format };
}

function unavailableError(): HttpError {
  return new HttpError(
    422,
    'video_unavailable',
    'This video is not available to approve. It may be private, age-restricted, or region-blocked.',
  );
}

function serviceError(): HttpError {
  return new HttpError(502, 'video_service_unavailable', 'The video service is temporarily unavailable. Try again.');
}

function classifyExtractionError(err: unknown): HttpError {
  if (!(err instanceof YtDlpError)) return serviceError();
  const stderr = err.stderr.toLowerCase();
  const unavailableMarkers = [
    'private video',
    'video unavailable',
    'this video is not available',
    'not available in your country',
    'age-restricted',
    'members-only',
    'incomplete youtube id',
    'removed by the uploader',
    'copyright',
  ];
  if (unavailableMarkers.some((marker) => stderr.includes(marker))) return unavailableError();
  if (err.timedOut) {
    console.error('[reelgate] yt-dlp extraction timed out');
    return new HttpError(502, 'video_service_unavailable', 'The video service took too long. Try again.');
  }
  console.error('[reelgate] yt-dlp extraction failed:', err.message, err.stderr.split('\n')[0]?.slice(0, 200) ?? '');
  return serviceError();
}

function buildPlayerResponse(cfg: AppConfig, info: YtDlpInfo, videoId: string): YTPlayerResponse {
  if (typeof info.id === 'string' && info.id !== videoId) {
    throw new Error('yt-dlp returned metadata for a different video');
  }
  if (info.is_live === true || info.live_status === 'is_live' || info.live_status === 'is_upcoming') {
    throw new HttpError(422, 'video_unavailable', 'Live streams are not available to approve.');
  }

  const durationRaw = numeric(info.duration);
  const durationMs = durationRaw !== undefined && durationRaw > 0 ? Math.round(durationRaw * 1000) : undefined;
  const progressive: YTFormat[] = [];
  const adaptive: YTFormat[] = [];
  const seenAdaptive = new Set<number>();
  for (const raw of info.formats ?? []) {
    const mapped = mapFormat(cfg, raw, durationMs);
    if (!mapped) continue;
    if (mapped.adaptive) {
      if (seenAdaptive.has(mapped.format.itag!)) continue;
      seenAdaptive.add(mapped.format.itag!);
      adaptive.push(mapped.format);
    } else {
      progressive.push(mapped.format);
    }
  }
  if (progressive.length === 0 && adaptive.length === 0) {
    throw unavailableError();
  }

  const durationSeconds = durationRaw !== undefined && durationRaw > 0 ? Math.round(durationRaw) : 0;
  const title = typeof info.title === 'string' ? info.title : '';
  const description = typeof info.description === 'string' ? info.description : '';
  const author =
    typeof info.uploader === 'string' && info.uploader
      ? info.uploader
      : typeof info.channel === 'string'
        ? info.channel
        : '';

  return {
    playabilityStatus: { status: 'OK' },
    videoDetails: {
      videoId,
      title,
      description,
      shortDescription: description,
      author,
      lengthSeconds: String(durationSeconds),
    },
    streamingData: { formats: progressive, adaptiveFormats: adaptive },
  };
}

function computeExpiry(player: YTPlayerResponse, now: number): number {
  const formats = [
    ...(player.streamingData?.formats ?? []),
    ...(player.streamingData?.adaptiveFormats ?? []),
  ];
  let earliest = Number.POSITIVE_INFINITY;
  for (const format of formats) {
    if (!format.url) continue;
    earliest = Math.min(earliest, trackExpiryFromUrl(format.url, now));
  }
  if (!Number.isFinite(earliest)) return now + 30 * 60 * 1000;
  return Math.max(now + 30_000, Math.min(earliest - 60_000, now + 6 * 60 * 60 * 1000));
}

async function extractEntry(cfg: AppConfig, videoId: string): Promise<ExtractionEntry> {
  let stdout: string;
  try {
    ({ stdout } = await runYtDlp(cfg, [`https://www.youtube.com/watch?v=${videoId}`], EXTRACT_TIMEOUT_MS));
  } catch (err) {
    throw classifyExtractionError(err);
  }
  let info: YtDlpInfo;
  try {
    info = JSON.parse(stdout) as YtDlpInfo;
  } catch {
    console.error('[reelgate] yt-dlp returned invalid JSON');
    throw serviceError();
  }
  let player: YTPlayerResponse;
  try {
    player = buildPlayerResponse(cfg, info, videoId);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    console.error('[reelgate] yt-dlp metadata mapping failed:', (err as Error).message);
    throw serviceError();
  }
  const now = Date.now();
  return { player, fetchedAt: now, expiresAt: computeExpiry(player, now) };
}

export async function getVideoData(
  cfg: AppConfig,
  videoId: string,
  options: { force?: boolean } = {},
): Promise<YTPlayerResponse> {
  const now = Date.now();
  const cached = extractionCache.get(videoId);
  if (!options.force && cached && cached.expiresAt > now) return cached.player;
  if (options.force && cached && now - cached.fetchedAt < 5_000) return cached.player;

  const inFlight = extractionInFlight.get(videoId);
  if (inFlight) return (await inFlight).player;

  const task = extractEntry(cfg, videoId);
  extractionInFlight.set(videoId, task);
  try {
    const entry = await task;
    extractionCache.set(videoId, entry);
    return entry.player;
  } finally {
    if (extractionInFlight.get(videoId) === task) extractionInFlight.delete(videoId);
  }
}

export function resolveTrackUpstream(
  player: YTPlayerResponse,
  kind: string,
  itag: number,
): { url: string; mime: string } | null {
  const list =
    kind === 'progressive'
      ? player.streamingData?.formats ?? []
      : player.streamingData?.adaptiveFormats ?? [];
  const format = list.find((candidate) => candidate.itag === itag && candidate.url && candidate.mimeType);
  if (!format?.url || !format.mimeType) return null;
  return { url: format.url, mime: baseMime(format.mimeType) };
}

export async function fetchVideoComments(
  cfg: AppConfig,
  videoId: string,
): Promise<{ author: string; text: string }[]> {
  const { stdout } = await runYtDlp(
    cfg,
    [
      '--write-comments',
      '--extractor-args',
      'youtube:comment_sort=top;max_comments=20,20,0,0',
      `https://www.youtube.com/watch?v=${videoId}`,
    ],
    COMMENTS_TIMEOUT_MS,
  );
  let info: YtDlpInfo;
  try {
    info = JSON.parse(stdout) as YtDlpInfo;
  } catch {
    throw new Error('comments_unavailable');
  }
  const comments = Array.isArray(info.comments) ? info.comments : [];
  return comments
    .slice(0, 20)
    .map((comment) => ({
      author: typeof comment.author === 'string' ? comment.author : '',
      text: typeof comment.text === 'string' ? comment.text : '',
    }))
    .filter((comment) => comment.text.length > 0);
}

interface InitIndexRanges {
  initRange: { start: string; end: string };
  indexRange: { start: string; end: string };
}

function parseMp4InitIndex(data: Buffer): InitIndexRanges | null {
  let offset = 0;
  let initRange: { start: string; end: string } | null = null;
  while (offset + 8 <= data.length) {
    const size32 = data.readUInt32BE(offset);
    const type = data.toString('latin1', offset + 4, offset + 8);
    let size = size32;
    let headerSize = 8;
    if (size32 === 1) {
      if (offset + 16 > data.length) return null;
      const large = data.readBigUInt64BE(offset + 8);
      if (large > BigInt(Number.MAX_SAFE_INTEGER)) return null;
      size = Number(large);
      headerSize = 16;
    } else if (size32 === 0) {
      return null;
    }
    if (!Number.isSafeInteger(size) || size < headerSize) return null;
    const end = offset + size;
    if (end > data.length) return null;
    if (type === 'moov') {
      initRange = { start: '0', end: String(end - 1) };
    } else if (type === 'sidx' && initRange) {
      return {
        initRange,
        indexRange: { start: String(offset), end: String(end - 1) },
      };
    } else if (type === 'mdat' || type === 'moof') {
      return null;
    }
    offset = end;
  }
  return null;
}

const EBML_ID = 0x1a45dfa3;
const EBML_SEGMENT = 0x18538067;
const EBML_TRACKS = 0x1654ae6b;
const EBML_CUES = 0x1c53bb6b;
const EBML_CLUSTER = 0x1f43b675;

function readEbmlVint(
  data: Buffer,
  offset: number,
  keepMarker: boolean,
): { value: number; length: number; unknown: boolean } | null {
  if (offset >= data.length) return null;
  const first = data[offset];
  if (first === 0) return null;
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (length > 8 || offset + length > data.length) return null;
  let value = BigInt(keepMarker ? first : first & (mask - 1));
  for (let i = 1; i < length; i += 1) {
    value = (value << 8n) | BigInt(data[offset + i]);
  }
  if (keepMarker) {
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    return { value: Number(value), length, unknown: false };
  }
  const allOnes = (1n << BigInt(7 * length)) - 1n;
  if (value === allOnes) return { value: 0, length, unknown: true };
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return { value: Number(value), length, unknown: false };
}

function parseWebmInitIndex(data: Buffer): InitIndexRanges | null {
  const ebmlId = readEbmlVint(data, 0, true);
  if (!ebmlId || ebmlId.value !== EBML_ID) return null;
  const ebmlSize = readEbmlVint(data, ebmlId.length, false);
  if (!ebmlSize || ebmlSize.unknown) return null;
  let offset = ebmlId.length + ebmlSize.length + ebmlSize.value;
  if (offset + 4 > data.length) return null;

  // Find the Segment element.
  for (let guard = 0; guard < 4; guard += 1) {
    const id = readEbmlVint(data, offset, true);
    if (!id) return null;
    if (id.value === EBML_SEGMENT) {
      const size = readEbmlVint(data, offset + id.length, false);
      if (!size) return null;
      offset += id.length + size.length;
      break;
    }
    const size = readEbmlVint(data, offset + id.length, false);
    if (!size || size.unknown) return null;
    offset += id.length + size.length + size.value;
    if (offset >= data.length) return null;
  }

  let initEnd: number | null = null;
  while (offset + 2 <= data.length) {
    const id = readEbmlVint(data, offset, true);
    if (!id) return null;
    const size = readEbmlVint(data, offset + id.length, false);
    if (!size || size.unknown) return null;
    const dataStart = offset + id.length + size.length;
    const dataEnd = dataStart + size.value;
    if (!Number.isSafeInteger(dataEnd) || dataEnd > data.length) return null;
    if (id.value === EBML_TRACKS) {
      initEnd = dataEnd;
    } else if (id.value === EBML_CUES) {
      if (initEnd === null) return null;
      return {
        initRange: { start: '0', end: String(initEnd - 1) },
        indexRange: { start: String(offset), end: String(dataEnd - 1) },
      };
    } else if (id.value === EBML_CLUSTER) {
      return null;
    }
    offset = dataEnd;
  }
  return null;
}

function parseInitIndex(data: Buffer): InitIndexRanges | null {
  if (data.length >= 4 && data.readUInt32BE(0) === EBML_ID) {
    return parseWebmInitIndex(data);
  }
  return parseMp4InitIndex(data);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function probeMediaRanges(cfg: AppConfig, url: string): Promise<InitIndexRanges | null> {
  const retryDelays = [400, 800, 1200];
  let lastError: Error | null = null;
  let prefixIndex = 0;
  let transientRetries = 0;
  let rounds = 0;
  while (rounds < 4) {
    rounds += 1;
    const prefixEnd = PROBE_PREFIXES[Math.min(prefixIndex, PROBE_PREFIXES.length - 1)];
    try {
      const data = await fetchUpstreamRange(cfg, url, `bytes=0-${prefixEnd}`, prefixEnd + 1, 12_000);
      const parsed = parseInitIndex(data);
      if (parsed) return parsed;
      lastError = new Error('unrecognized media header');
      prefixIndex += 1;
    } catch (err) {
      lastError = err as Error;
      const status = err instanceof UpstreamHttpError ? err.status : null;
      const transient = status === 403 || status === 429 || (status !== null && status >= 500);
      if (!transient) break;
      const delay = retryDelays[transientRetries];
      if (delay === undefined) break;
      transientRetries += 1;
      await sleep(delay);
    }
  }
  console.error('[reelgate] Media range probe failed:', lastError?.message ?? 'unknown error');
  return null;
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let index = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index];
      index += 1;
      await fn(current);
    }
  });
  await Promise.all(workers);
}

export async function prepareDashFormats(
  cfg: AppConfig,
  player: YTPlayerResponse,
  mode: 'mp4' | 'webm',
  maxHeight = 1080,
): Promise<void> {
  const selected = selectMedia(player, mode, maxHeight);
  if (!selected) return;
  const formats = [selected.audio.format, ...selected.videos.map((video) => video.format)];
  const pending = formats.filter(
    (format) => format.url && (!usableRange(format.initRange) || !usableRange(format.indexRange)),
  );
  await mapLimit(pending, 2, async (format) => {
    const ranges = await probeMediaRanges(cfg, format.url!);
    if (!ranges) return;
    format.initRange = ranges.initRange;
    format.indexRange = ranges.indexRange;
  });
}
