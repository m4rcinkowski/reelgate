import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from './config';
import { newToken } from './crypto';
import { HttpError } from './errors';
import { sanitizePlainText, sanitizeSingleLine } from './sanitize';

const MAX_CAPTURE_BYTES = 1024 * 1024;
const MAX_MOOV_BYTES = 16 * 1024 * 1024;
const SHORTCODE = /^[A-Za-z0-9_-]{5,32}$/;
const FACEBOOK_ID = /^\d{5,30}$/;
const FACEBOOK_SHARE_TOKEN = /^[A-Za-z0-9_-]{5,64}$/;

export type StoredMediaProvider = 'instagram' | 'facebook';

let importQueue: Promise<void> = Promise.resolve();

export function withMediaImportLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = importQueue.then(fn, fn);
  importQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export interface StoredMediaSource {
  sourceId: string;
  canonicalUrl: string;
}

export function parseInstagramUrl(raw: string): StoredMediaSource | null {
  let input = raw.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) {
    if (/^(?:www\.|m\.)?instagram\.com\//i.test(input)) {
      input = `https://${input}`;
    }
  }
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase();
  if (host !== 'instagram.com' && host !== 'www.instagram.com' && host !== 'm.instagram.com') return null;

  const parts = url.pathname.split('/').filter(Boolean);
  const kindIndex = parts.findIndex((part) => ['reel', 'reels', 'p', 'tv'].includes(part.toLowerCase()));
  if (kindIndex < 0 || kindIndex > 1) return null;
  const kindRaw = parts[kindIndex].toLowerCase();
  const shortcode = parts[kindIndex + 1] ?? '';
  if (!SHORTCODE.test(shortcode)) return null;
  const kind = kindRaw === 'reels' ? 'reel' : kindRaw;
  return {
    sourceId: shortcode,
    canonicalUrl: `https://www.instagram.com/${kind}/${shortcode}/`,
  };
}

export function parseFacebookUrl(raw: string): StoredMediaSource | null {
  let input = raw.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) {
    if (/^(?:[a-z0-9-]+\.)?facebook\.com\//i.test(input) || /^(?:www\.)?fb\.watch\//i.test(input)) {
      input = `https://${input}`;
    }
  }
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase();
  const isFacebook =
    host === 'facebook.com' ||
    host.endsWith('.facebook.com');
  const isFbWatch = host === 'fb.watch' || host === 'www.fb.watch';
  if (!isFacebook && !isFbWatch) return null;

  const parts = url.pathname.split('/').filter(Boolean);
  if (isFbWatch) {
    const token = parts[0] ?? '';
    if (!FACEBOOK_SHARE_TOKEN.test(token)) return null;
    return {
      sourceId: token,
      canonicalUrl: `https://fb.watch/${token}/`,
    };
  }

  if (parts[0]?.toLowerCase() === 'share' && ['r', 'v', 'p'].includes(parts[1]?.toLowerCase() ?? '')) {
    const token = parts[2] ?? '';
    if (!FACEBOOK_SHARE_TOKEN.test(token)) return null;
    return {
      sourceId: token,
      canonicalUrl: `https://www.facebook.com/share/${parts[1].toLowerCase()}/${token}/`,
    };
  }

  let sourceId: string | null = null;
  let isReel = false;
  const queryVideoId = url.searchParams.get('v') ?? url.searchParams.get('video_id') ?? '';
  const pathname = url.pathname.replace(/\/+$/, '');
  if ((/^\/watch$/i.test(pathname) || /^\/video\.php$/i.test(pathname)) && FACEBOOK_ID.test(queryVideoId)) {
    sourceId = queryVideoId;
  }

  for (let index = 0; index < parts.length - 1; index += 1) {
    const kind = parts[index].toLowerCase();
    if (kind !== 'reel' && kind !== 'reels' && kind !== 'videos' && kind !== 'video') continue;
    const candidate = parts[index + 1] ?? '';
    if (!FACEBOOK_ID.test(candidate)) continue;
    sourceId = candidate;
    isReel = kind === 'reel' || kind === 'reels';
    break;
  }

  if (!sourceId) return null;
  return {
    sourceId,
    canonicalUrl: isReel
      ? `https://www.facebook.com/reel/${sourceId}/`
      : `https://www.facebook.com/watch/?v=${sourceId}`,
  };
}

interface StoredMediaInfo {
  _type?: unknown;
  id?: unknown;
  title?: unknown;
  description?: unknown;
  uploader?: unknown;
  channel?: unknown;
  duration?: unknown;
  entries?: unknown;
  playlist_count?: unknown;
}

interface DownloadFileResult {
  info: StoredMediaInfo;
  mediaFile: string;
}

class StoredMediaDownloadError extends Error {
  readonly stderr: string;
  readonly timedOut: boolean;

  constructor(message: string, options: { stderr?: string; timedOut?: boolean } = {}) {
    super(message);
    this.name = 'StoredMediaDownloadError';
    this.stderr = options.stderr ?? '';
    this.timedOut = Boolean(options.timedOut);
  }
}

function runStoredMediaDownload(
  cfg: AppConfig,
  canonicalUrl: string,
  tempDir: string,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const args = [
      '--no-config',
      '--no-playlist',
      '--no-warnings',
      '--no-progress',
      '--no-cache-dir',
      '--write-info-json',
      '--socket-timeout',
      '20',
      '--retries',
      '2',
      '--max-filesize',
      `${Math.max(1, Math.floor(cfg.instagramMaxBytes / (1024 * 1024)))}M`,
      '-f',
      'b[ext=mp4]',
      '-o',
      path.join(tempDir, 'media.%(ext)s'),
    ];
    if (cfg.denoPath) args.push('--js-runtimes', `deno:${cfg.denoPath}`);
    args.push('--', canonicalUrl);

    let settled = false;
    let totalOut = 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    const child = spawn(cfg.ytDlpPath, args, {
      cwd: tempDir,
      env: { ...process.env, HOME: cfg.dataDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const finish = (err?: StoredMediaDownloadError, value?: { stdout: string; stderr: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(value!);
    };

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new StoredMediaDownloadError('yt-dlp timed out', { timedOut: true }));
    }, cfg.instagramDownloadTimeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      if (settled || totalOut >= MAX_CAPTURE_BYTES) return;
      const remaining = MAX_CAPTURE_BYTES - totalOut;
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      totalOut += slice.length;
      stdoutChunks.push(slice);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (settled || totalOut >= MAX_CAPTURE_BYTES) return;
      const remaining = MAX_CAPTURE_BYTES - totalOut;
      const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      totalOut += slice.length;
      stderrChunks.push(slice);
    });
    child.on('error', (err) => finish(new StoredMediaDownloadError(`failed to start yt-dlp: ${err.message}`)));
    child.on('close', (code) => {
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      if (code !== 0) {
        finish(new StoredMediaDownloadError(`yt-dlp exited with code ${code ?? 'unknown'}`, { stderr }));
        return;
      }
      finish(undefined, { stdout, stderr });
    });
  });
}

const PROVIDER_COPY: Record<
  StoredMediaProvider,
  {
    label: string;
    fallbackTitle: string;
    unavailableCode: string;
    unavailableMessage: string;
    unsupportedCode: string;
    unsupportedMessage: string;
  }
> = {
  instagram: {
    label: 'Instagram',
    fallbackTitle: 'Instagram reel',
    unavailableCode: 'instagram_unavailable',
    unavailableMessage: "This Instagram post isn't available. Only public single-video posts can be approved.",
    unsupportedCode: 'instagram_unsupported',
    unsupportedMessage:
      "This Instagram post can't be stored. Only a single public video with an H.264/AAC MP4 is supported.",
  },
  facebook: {
    label: 'Facebook',
    fallbackTitle: 'Facebook video',
    unavailableCode: 'facebook_unavailable',
    unavailableMessage: "This Facebook video isn't available. Only public single videos can be approved.",
    unsupportedCode: 'facebook_unsupported',
    unsupportedMessage:
      "This Facebook video can't be stored. Only a single public video with an H.264/AAC MP4 is supported.",
  },
};

function mapDownloadError(err: unknown, provider: StoredMediaProvider): HttpError {
  const copy = PROVIDER_COPY[provider];
  if (!(err instanceof StoredMediaDownloadError)) {
    return new HttpError(502, 'video_service_unavailable', 'The video service is temporarily unavailable. Try again.');
  }
  if (err.timedOut) {
    console.error(`[reelgate] ${copy.label} download timed out`);
    return new HttpError(502, 'video_service_unavailable', 'The video service took too long. Try again.');
  }
  const stderr = err.stderr.toLowerCase();
  if (stderr.includes('max-filesize')) {
    return new HttpError(413, 'media_too_large', 'This video is too large to store.');
  }
  const unsupportedMarkers = [
    'requested format is not available',
    'no video',
    'there is no video',
    'unsupported url',
    'no video formats found',
    'not a video',
  ];
  if (unsupportedMarkers.some((marker) => stderr.includes(marker))) {
    return new HttpError(422, copy.unsupportedCode, copy.unsupportedMessage);
  }
  if (stderr.includes('login required') || stderr.includes('rate-limit') || stderr.includes('rate limit')) {
    console.error(`[reelgate] ${copy.label} download blocked (login/rate limit)`);
    return new HttpError(422, copy.unavailableCode, copy.unavailableMessage);
  }
  console.error(`[reelgate] ${copy.label} download failed:`, err.message);
  return new HttpError(422, copy.unavailableCode, copy.unavailableMessage);
}

interface Mp4Inspection {
  hasAvc: boolean;
  hasAac: boolean;
  durationSeconds: number;
}

function readU32(buffer: Buffer, offset: number): number {
  return buffer.readUInt32BE(offset);
}

function walkMp4Boxes(
  buffer: Buffer,
  start: number,
  end: number,
  state: { entries: string[]; durationSeconds: number },
  depth = 0,
): void {
  if (depth > 12) return;
  let offset = start;
  while (offset + 8 <= end) {
    let size = readU32(buffer, offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    let headerSize = 8;
    if (size === 1) {
      if (offset + 16 > end) return;
      const large = buffer.readBigUInt64BE(offset + 8);
      if (large > BigInt(Number.MAX_SAFE_INTEGER)) return;
      size = Number(large);
      headerSize = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < headerSize || offset + size > end) return;
    const contentStart = offset + headerSize;
    const boxEnd = offset + size;

    if (type === 'moov' || type === 'trak' || type === 'mdia' || type === 'minf' || type === 'stbl') {
      walkMp4Boxes(buffer, contentStart, boxEnd, state, depth + 1);
    } else if (type === 'stsd') {
      if (contentStart + 8 <= boxEnd) {
        const count = readU32(buffer, contentStart + 4);
        let pos = contentStart + 8;
        for (let i = 0; i < count && pos + 8 <= boxEnd; i += 1) {
          const entrySize = readU32(buffer, pos);
          const entryType = buffer.toString('latin1', pos + 4, pos + 8);
          state.entries.push(entryType);
          if (entrySize < 8) break;
          pos += entrySize;
        }
      }
    } else if (type === 'mvhd') {
      if (contentStart + 20 <= boxEnd) {
        const version = buffer[contentStart];
        let timescale = 0;
        let duration = 0;
        if (version === 1 && contentStart + 32 <= boxEnd) {
          timescale = readU32(buffer, contentStart + 20);
          const rawDuration = buffer.readBigUInt64BE(contentStart + 24);
          duration = rawDuration > BigInt(Number.MAX_SAFE_INTEGER) ? 0 : Number(rawDuration);
        } else {
          timescale = readU32(buffer, contentStart + 12);
          duration = readU32(buffer, contentStart + 16);
        }
        if (timescale > 0 && duration > 0) {
          state.durationSeconds = duration / timescale;
        }
      }
    }
    offset = boxEnd;
  }
}

async function inspectMp4(filePath: string): Promise<Mp4Inspection | null> {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const stat = await handle.stat();
    const header = Buffer.alloc(16);
    let offset = 0;
    for (let guard = 0; guard < 8; guard += 1) {
      if (offset + 8 > stat.size) return null;
      const { bytesRead } = await handle.read(header, 0, 16, offset);
      if (bytesRead < 8) return null;
      let size = header.readUInt32BE(0);
      const type = header.toString('latin1', 4, 8);
      let headerSize = 8;
      if (size === 1) {
        if (bytesRead < 16) return null;
        const large = header.readBigUInt64BE(8);
        if (large > BigInt(Number.MAX_SAFE_INTEGER)) return null;
        size = Number(large);
        headerSize = 16;
      } else if (size === 0) {
        size = stat.size - offset;
      }
      if (size < headerSize || offset + size > stat.size) return null;
      if (type === 'ftyp') {
        offset += size;
        continue;
      }
      if (type === 'moov') {
        if (size > MAX_MOOV_BYTES) return null;
        const moov = Buffer.alloc(size);
        const result = await handle.read(moov, 0, size, offset);
        if (result.bytesRead !== size) return null;
        const state = { entries: [] as string[], durationSeconds: 0 };
        walkMp4Boxes(moov, 0, moov.length, state);
        return {
          hasAvc: state.entries.some((entry) => entry === 'avc1' || entry === 'avc3'),
          hasAac: state.entries.includes('mp4a'),
          durationSeconds: state.durationSeconds,
        };
      }
      return null;
    }
    return null;
  } finally {
    await handle.close();
  }
}

export interface StoredMediaImportResult {
  sourceId: string;
  title: string;
  description: string;
  author: string;
  durationSeconds: number;
  mediaRelPath: string;
  mediaBytes: number;
  mediaMime: string;
}

export async function downloadStoredVideo(
  cfg: AppConfig,
  provider: StoredMediaProvider,
  source: StoredMediaSource,
): Promise<StoredMediaImportResult> {
  const copy = PROVIDER_COPY[provider];
  const tmpRoot = path.join(cfg.mediaDir, 'tmp');
  await fs.promises.mkdir(tmpRoot, { recursive: true });
  const tempDir = await fs.promises.mkdtemp(path.join(tmpRoot, `${provider}-`));
  try {
    try {
      await runStoredMediaDownload(cfg, source.canonicalUrl, tempDir);
    } catch (err) {
      throw mapDownloadError(err, provider);
    }

    const entries = await fs.promises.readdir(tempDir);
    const infoName = entries.find((entry) => entry.endsWith('.info.json'));
    const mediaNames = entries.filter(
      (entry) => entry.startsWith('media.') && !entry.endsWith('.info.json') && !entry.endsWith('.part'),
    );
    if (!infoName || mediaNames.length !== 1 || !mediaNames[0].toLowerCase().endsWith('.mp4')) {
      throw new HttpError(422, copy.unsupportedCode, copy.unsupportedMessage);
    }
    let info: StoredMediaInfo;
    try {
      info = JSON.parse(await fs.promises.readFile(path.join(tempDir, infoName), 'utf8')) as StoredMediaInfo;
    } catch {
      throw new HttpError(502, 'video_service_unavailable', 'The video service is temporarily unavailable. Try again.');
    }
    const reportedId = typeof info.id === 'string' ? info.id : typeof info.id === 'number' ? String(info.id) : '';
    const idMismatch =
      reportedId.length > 0 &&
      (provider === 'instagram' || FACEBOOK_ID.test(source.sourceId)) &&
      reportedId !== source.sourceId;
    if (
      info._type === 'playlist' ||
      (Array.isArray(info.entries) && info.entries.length > 0) ||
      (typeof info.playlist_count === 'number' && info.playlist_count > 1) ||
      idMismatch
    ) {
      throw new HttpError(422, copy.unsupportedCode, copy.unsupportedMessage);
    }

    const mediaFile = path.join(tempDir, mediaNames[0]);
    const stat = await fs.promises.stat(mediaFile);
    if (stat.size <= 0 || !stat.isFile()) {
      throw new HttpError(502, 'video_service_unavailable', 'The video service is temporarily unavailable. Try again.');
    }
    if (stat.size > cfg.instagramMaxBytes) {
      throw new HttpError(413, 'media_too_large', 'This video is too large to store.');
    }
    const inspection = await inspectMp4(mediaFile);
    if (!inspection || !inspection.hasAvc || !inspection.hasAac) {
      throw new HttpError(422, copy.unsupportedCode, copy.unsupportedMessage);
    }

    const caption = typeof info.description === 'string' ? info.description : '';
    const captionFirstLine = caption
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    const rawAuthor =
      typeof info.uploader === 'string' && info.uploader
        ? info.uploader
        : typeof info.channel === 'string'
          ? info.channel
          : '';
    const author = sanitizeSingleLine(rawAuthor, 160);
    const rawTitle =
      captionFirstLine ||
      (typeof info.title === 'string' ? info.title : '') ||
      (author ? `${copy.label} video by ${author}` : '');
    const title = sanitizeSingleLine(rawTitle, 240) || copy.fallbackTitle;
    const description = sanitizePlainText(caption || (typeof info.title === 'string' ? info.title : ''), 6000);
    const infoDuration = typeof info.duration === 'number' && Number.isFinite(info.duration) ? info.duration : 0;
    const durationSeconds = Math.max(0, Math.round(infoDuration > 0 ? infoDuration : inspection.durationSeconds));

    const finalDir = path.join(cfg.mediaDir, provider);
    await fs.promises.mkdir(finalDir, { recursive: true });
    const fileName = `${newToken(18)}.mp4`;
    const finalPath = path.join(finalDir, fileName);
    await fs.promises.chmod(mediaFile, 0o600);
    await fs.promises.rename(mediaFile, finalPath);

    return {
      sourceId: source.sourceId,
      title,
      description,
      author,
      durationSeconds,
      mediaRelPath: path.posix.join(provider, fileName),
      mediaBytes: stat.size,
      mediaMime: 'video/mp4',
    };
  } finally {
    await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function cleanupStaleMediaTemps(cfg: AppConfig): Promise<void> {
  const tmpRoot = path.join(cfg.mediaDir, 'tmp');
  let entries: string[];
  try {
    entries = await fs.promises.readdir(tmpRoot);
  } catch {
    return;
  }
  const cutoff = Date.now() - Math.max(cfg.instagramDownloadTimeoutMs * 2, 10 * 60 * 1000);
  for (const entry of entries) {
    const fullPath = path.join(tmpRoot, entry);
    try {
      const stat = await fs.promises.stat(fullPath);
      if (stat.isDirectory() && stat.mtimeMs < cutoff) {
        await fs.promises.rm(fullPath, { recursive: true, force: true });
      }
    } catch {
      // ignore races/vanished temp dirs
    }
  }
}
