import { HttpError } from './errors';
import { sanitizePlainText, sanitizeSingleLine } from './sanitize';

export interface YTFormat {
  itag?: number;
  url?: string;
  signatureCipher?: string;
  mimeType?: string;
  bitrate?: number;
  width?: number;
  height?: number;
  fps?: number;
  contentLength?: string;
  approxDurationMs?: string;
  audioSampleRate?: string;
  audioChannels?: number;
  initRange?: { start?: string; end?: string };
  indexRange?: { start?: string; end?: string };
}

export interface YTPlayerResponse {
  playabilityStatus?: {
    status?: string;
    reason?: string;
  };
  videoDetails?: {
    videoId?: string;
    title?: string;
    description?: string;
    shortDescription?: string;
    author?: string;
    lengthSeconds?: string;
  };
  microformat?: {
    playerMicroformatRenderer?: {
      description?: {
        simpleText?: string;
        runs?: { text?: string }[];
      };
    };
  };
  streamingData?: {
    formats?: YTFormat[];
    adaptiveFormats?: YTFormat[];
  };
}

export interface VideoIdResult {
  videoId: string;
}

export function parseYoutubeUrl(raw: string): VideoIdResult {
  let input = raw.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) {
    if (/^(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)\//i.test(input)) {
      input = `https://${input}`;
    }
  }

  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new HttpError(400, 'invalid_url', 'Paste a full YouTube video link.');
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new HttpError(400, 'invalid_url', 'Paste a full YouTube video link.');
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const isYoutube = host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com' || host === 'm.youtube-nocookie.com';
  const isShort = host === 'youtu.be' || host === 'www.youtu.be';
  let candidate: string | null = null;

  if (isShort) {
    candidate = url.pathname.split('/').filter(Boolean)[0] ?? null;
  } else if (isYoutube) {
    if (url.pathname === '/watch' || url.pathname === '/watch/') {
      candidate = url.searchParams.get('v');
    } else {
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live' || parts[0] === 'v') {
        candidate = parts[1] ?? null;
      }
    }
  }

  if (!candidate || !/^[A-Za-z0-9_-]{11}$/.test(candidate)) {
    throw new HttpError(400, 'invalid_url', 'That link does not contain a YouTube video ID.');
  }

  return { videoId: candidate };
}

export interface SanitizedMetadata {
  title: string;
  description: string;
  author: string;
  durationSeconds: number;
}

export function extractMetadata(player: YTPlayerResponse): SanitizedMetadata {
  const details = player.videoDetails ?? {};
  const title = sanitizeSingleLine(details.title, 240) || 'Untitled video';
  let rawDescription = details.description || details.shortDescription || '';
  if (!rawDescription) {
    const micro = player.microformat?.playerMicroformatRenderer?.description;
    if (typeof micro?.simpleText === 'string') {
      rawDescription = micro.simpleText;
    } else if (Array.isArray(micro?.runs)) {
      rawDescription = micro.runs.map((run) => run.text ?? '').join('');
    }
  }
  const description = sanitizePlainText(rawDescription, 6000);
  const author = sanitizeSingleLine(details.author, 160);
  const parsedDuration = Number.parseInt(details.lengthSeconds ?? '0', 10);
  const durationSeconds = Number.isFinite(parsedDuration) && parsedDuration > 0 ? parsedDuration : 0;
  return { title, description, author, durationSeconds };
}

export function assertPlayable(player: YTPlayerResponse): void {
  const status = player.playabilityStatus?.status;
  if (status !== 'OK') {
    throw new HttpError(
      422,
      'video_unavailable',
      'This video is not available to approve. It may be private, age-restricted, or region-blocked.',
    );
  }
}

function codecsFromMime(mimeType: string | undefined): string {
  if (!mimeType) return '';
  const match = /codecs="([^"]+)"/i.exec(mimeType);
  return match?.[1] ?? '';
}

export function baseMime(mimeType: string | undefined): string {
  if (!mimeType) return '';
  return mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
}

export function usableRange(range: { start?: string; end?: string } | undefined): boolean {
  if (!range) return false;
  const start = Number.parseInt(range.start ?? '', 10);
  const end = Number.parseInt(range.end ?? '', 10);
  return Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end >= start;
}

function uniqueAdaptiveFormats(player: YTPlayerResponse): YTFormat[] {
  const all = [...(player.streamingData?.adaptiveFormats ?? [])];
  const byItag = new Map<number, YTFormat>();
  for (const format of all) {
    if (typeof format.itag !== 'number') continue;
    if (!format.url) continue;
    if (!byItag.has(format.itag)) byItag.set(format.itag, format);
  }
  return [...byItag.values()];
}

export function trackExpiryFromUrl(upstreamUrl: string, now = Date.now()): number {
  try {
    const expire = Number.parseInt(new URL(upstreamUrl).searchParams.get('expire') ?? '', 10);
    if (Number.isFinite(expire) && expire > Math.floor(now / 1000)) {
      return expire * 1000;
    }
  } catch {
    // use default below
  }
  return now + 5 * 60 * 60 * 1000;
}

export interface SelectedTrack {
  format: YTFormat;
  mime: string;
  codecs: string;
}

export interface SelectedMedia {
  audio: SelectedTrack;
  videos: SelectedTrack[];
}

/**
 * Selects audio and video adaptive tracks for a container/codec family.
 * Formats do not need init/index ranges yet; those are probed before the
 * manifest is built. buildDashManifest filters out any format lacking them.
 */
export function selectMedia(player: YTPlayerResponse, mode: 'mp4' | 'webm', maxHeight = 1080): SelectedMedia | null {
  const formats = uniqueAdaptiveFormats(player);
  const audioCandidates: SelectedTrack[] = [];
  const videoCandidates: SelectedTrack[] = [];

  for (const format of formats) {
    const mime = baseMime(format.mimeType);
    const codecs = codecsFromMime(format.mimeType);
    if (mode === 'mp4') {
      if (mime === 'audio/mp4' && codecs.toLowerCase().startsWith('mp4a')) {
        audioCandidates.push({ format, mime, codecs });
      }
      if (mime === 'video/mp4' && codecs.toLowerCase().startsWith('avc1')) {
        videoCandidates.push({ format, mime, codecs });
      }
    } else {
      if (mime === 'audio/webm' && codecs.toLowerCase().startsWith('opus')) {
        audioCandidates.push({ format, mime, codecs });
      }
      if (mime === 'video/webm' && /^vp0?9(?:\.|$)/i.test(codecs)) {
        videoCandidates.push({ format, mime, codecs });
      }
    }
  }

  if (mode === 'mp4' && videoCandidates.length === 0) {
    for (const format of formats) {
      const mime = baseMime(format.mimeType);
      const codecs = codecsFromMime(format.mimeType);
      if (mime === 'video/mp4' && codecs.toLowerCase().startsWith('av01')) {
        videoCandidates.push({ format, mime, codecs });
      }
    }
  }

  if (audioCandidates.length === 0 || videoCandidates.length === 0) return null;

  const bestAudio = [...audioCandidates].sort((a, b) => (b.format.bitrate ?? 0) - (a.format.bitrate ?? 0))[0];
  let videos = videoCandidates.filter((item) => {
    const height = item.format.height ?? 0;
    return height > 0 && height <= maxHeight;
  });
  if (videos.length === 0) videos = videoCandidates;
  videos = [...videos].sort((a, b) => (a.format.bitrate ?? 0) - (b.format.bitrate ?? 0));

  return { audio: bestAudio, videos };
}

export interface TrackCreationRequest {
  kind: 'audio' | 'video';
  format: 'mp4' | 'webm';
  upstreamUrl: string;
  itag: number;
  mime: string;
  expiresAt: number;
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatSeconds(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 1;
  return safe.toFixed(3);
}

function usableAdaptiveFormats(player: YTPlayerResponse): YTFormat[] {
  return uniqueAdaptiveFormats(player).filter(
    (format) => usableRange(format.initRange) && usableRange(format.indexRange),
  );
}

export function buildDashManifest(options: {
  player: YTPlayerResponse;
  mode: 'mp4' | 'webm';
  maxHeight?: number;
  basePath: string;
  createTrack: (request: TrackCreationRequest) => string;
  now?: number;
}): string {
  const { player, mode, basePath, createTrack } = options;
  const maxHeight = options.maxHeight ?? 1080;
  const selected = selectMedia(
    { ...player, streamingData: { ...player.streamingData, adaptiveFormats: usableAdaptiveFormats(player) } },
    mode,
    maxHeight,
  );
  if (!selected) {
    throw new HttpError(502, 'playback_unavailable', 'Playback is not available for this video in your browser.');
  }

  const { audio, videos } = selected;
  const now = options.now ?? Date.now();
  const audioMime = audio.mime;
  const videoMime = videos[0]?.mime ?? (mode === 'mp4' ? 'video/mp4' : 'video/webm');

  const audioExpiry = trackExpiryFromUrl(audio.format.url!, now);
  const audioToken = createTrack({
    kind: 'audio',
    format: mode,
    upstreamUrl: audio.format.url!,
    itag: audio.format.itag!,
    mime: audioMime,
    expiresAt: audioExpiry,
  });

  const durationCandidates = [audio.format.approxDurationMs, ...videos.map((v) => v.format.approxDurationMs)]
    .map((value) => Number.parseFloat(value ?? ''))
    .filter((value) => Number.isFinite(value) && value > 0);
  let durationSeconds = durationCandidates.length > 0 ? Math.max(...durationCandidates) / 1000 : 0;
  if (!durationSeconds) {
    durationSeconds = Number.parseFloat(player.videoDetails?.lengthSeconds ?? '0');
  }

  const audioRep = `<Representation id="${audio.format.itag}" bandwidth="${audio.format.bitrate ?? 1}" codecs="${xmlEscape(audio.codecs)}" audioSamplingRate="${audio.format.audioSampleRate ?? '48000'}"><AudioChannelConfiguration schemeIdUri="urn:mpeg:dash:23003:3:audio_channel_configuration:2011" value="${audio.format.audioChannels ?? 2}"/><BaseURL>${xmlEscape(`${basePath}/t/${audioToken}`)}</BaseURL><SegmentBase indexRange="${audio.format.indexRange!.start}-${audio.format.indexRange!.end}"><Initialization range="${audio.format.initRange!.start}-${audio.format.initRange!.end}"/></SegmentBase></Representation>`;

  const videoReps = videos.map((video) => {
    const expiry = trackExpiryFromUrl(video.format.url!, now);
    const token = createTrack({
      kind: 'video',
      format: mode,
      upstreamUrl: video.format.url!,
      itag: video.format.itag!,
      mime: video.mime,
      expiresAt: expiry,
    });
    const width = video.format.width ?? 0;
    const height = video.format.height ?? 0;
    return `<Representation id="${video.format.itag}" bandwidth="${video.format.bitrate ?? 1}" width="${width}" height="${height}" codecs="${xmlEscape(video.codecs)}"><BaseURL>${xmlEscape(`${basePath}/t/${token}`)}</BaseURL><SegmentBase indexRange="${video.format.indexRange!.start}-${video.format.indexRange!.end}"><Initialization range="${video.format.initRange!.start}-${video.format.initRange!.end}"/></SegmentBase></Representation>`;
  }).join('');

  const fps = videos[0]?.format.fps ?? 30;

  return `<?xml version="1.0" encoding="utf-8"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" minBufferTime="PT1.500S" profiles="urn:mpeg:dash:profile:isoff-main:2011" type="static" mediaPresentationDuration="PT${formatSeconds(durationSeconds)}S"><Period><AdaptationSet id="0" mimeType="${xmlEscape(audioMime)}" startWithSAP="1" subsegmentAlignment="true" lang="und" contentType="audio"><Role schemeIdUri="urn:mpeg:dash:role:2011" value="main"/>${audioRep}</AdaptationSet><AdaptationSet id="1" mimeType="${xmlEscape(videoMime)}" startWithSAP="1" subsegmentAlignment="true" maxPlayoutRate="1" frameRate="${fps}" contentType="video">${videoReps}</AdaptationSet></Period></MPD>`;
}

export interface ProgressiveSelection {
  upstreamUrl: string;
  itag: number;
  mime: string;
  expiresAt: number;
}

export function selectProgressiveFormat(player: YTPlayerResponse, now = Date.now()): ProgressiveSelection | null {
  const formats = player.streamingData?.formats ?? [];
  if (formats.length === 0) return null;
  const sorted = [...formats]
    .filter((f) => typeof f.url === 'string' && f.mimeType && typeof f.itag === 'number')
    .sort((a, b) => {
      const a18 = a.itag === 18 ? 0 : 1;
      const b18 = b.itag === 18 ? 0 : 1;
      if (a18 !== b18) return a18 - b18;
      const aMp4 = baseMime(a.mimeType) === 'video/mp4' ? 0 : 1;
      const bMp4 = baseMime(b.mimeType) === 'video/mp4' ? 0 : 1;
      if (aMp4 !== bMp4) return aMp4 - bMp4;
      return (b.height ?? 0) - (a.height ?? 0);
    });
  const chosen = sorted[0];
  if (!chosen?.url || !chosen.mimeType || typeof chosen.itag !== 'number') return null;
  const mime = baseMime(chosen.mimeType);
  if (mime !== 'video/mp4' && mime !== 'video/webm') return null;
  return {
    upstreamUrl: chosen.url,
    itag: chosen.itag,
    mime,
    expiresAt: trackExpiryFromUrl(chosen.url, now),
  };
}
