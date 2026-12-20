import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { AuthenticationResponseJSON, RegistrationResponseJSON, WebAuthnCredential } from '@simplewebauthn/server';
import { loadConfig, type AppConfig } from './config';
import {
  Db,
  type ChallengeRow,
  type CommentCacheRow,
  type CredentialRow,
  type GrantRow,
  type ParentSessionRow,
  type PlaybackTrackRow,
  type VideoRow,
  type ViewerRow,
  type WatchContextRow,
} from './db';
import { HttpError } from './errors';
import { constantTimeEqual, decryptSecret, encryptSecret, newToken, sha256Hex } from './crypto';
import { sanitizePlainText, sanitizeSingleLine } from './sanitize';
import {
  cleanupStaleMediaTemps,
  downloadStoredVideo,
  parseFacebookUrl,
  parseInstagramUrl,
  withMediaImportLock,
} from './stored-media';
import { fetchVideoComments, getVideoData, prepareDashFormats, resolveTrackUpstream } from './ytdlp';
import { isAllowedMediaUrl, openUpstreamStream } from './upstream';
import {
  assertPlayable,
  buildDashManifest,
  extractMetadata,
  parseYoutubeUrl,
  selectProgressiveFormat,
  trackExpiryFromUrl,
} from './youtube';

const PARENT_COOKIE = 'rg_parent';
const VIEWER_COOKIE = 'rg_viewer';
const CHALLENGE_COOKIE = 'rg_chal';

const PARENT_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const VIEWER_TTL_MS = 180 * 24 * 60 * 60 * 1000;
const WATCH_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const ELEVATED_WINDOW_MS = 60 * 1000;
const COMMENTS_TTL_MS = 30 * 60 * 1000;

const PARENT_USER_ID = createHash('sha256').update('reelgate-parent-user-v1').digest();

const securityPolicy = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

interface AppContext {
  cfg: AppConfig;
  db: Db;
  app: FastifyInstance;
}

function parseCookies(req: FastifyRequest): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    const raw = part.slice(index + 1).trim();
    try {
      out[name] = decodeURIComponent(raw);
    } catch {
      out[name] = raw;
    }
  }
  return out;
}

function appendCookie(
  reply: FastifyReply,
  name: string,
  value: string,
  options: { maxAgeSeconds?: number; secure: boolean; path?: string },
): void {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${options.path ?? '/'}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (options.maxAgeSeconds !== undefined) parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`);
  if (options.secure) parts.push('Secure');
  const existing = reply.getHeader('set-cookie');
  const cookies = Array.isArray(existing) ? existing.map(String) : existing ? [String(existing)] : [];
  cookies.push(parts.join('; '));
  reply.header('set-cookie', cookies);
}

function clearCookie(reply: FastifyReply, name: string, secure: boolean): void {
  appendCookie(reply, name, '', { maxAgeSeconds: 0, secure });
}

function getParentSession(ctx: AppContext, req: FastifyRequest): ParentSessionRow | null {
  const raw = parseCookies(req)[PARENT_COOKIE];
  if (!raw) return null;
  const row = ctx.db.get<ParentSessionRow>('SELECT * FROM parent_sessions WHERE id_hash = ?', sha256Hex(raw));
  if (!row || row.expires_at <= Date.now()) return null;
  return row;
}

function requireParentSession(ctx: AppContext, req: FastifyRequest): ParentSessionRow {
  const session = getParentSession(ctx, req);
  if (!session) {
    throw new HttpError(401, 'not_signed_in', 'Sign in with your parent passkey again.');
  }
  return session;
}

function requireElevation(ctx: AppContext, req: FastifyRequest): ParentSessionRow {
  const session = requireParentSession(ctx, req);
  if (session.elevated_until <= Date.now()) {
    throw new HttpError(403, 'step_up_required', 'Confirm this action with your passkey.');
  }
  return session;
}

function consumeElevation(ctx: AppContext, session: ParentSessionRow): void {
  ctx.db.run('UPDATE parent_sessions SET elevated_until = 0 WHERE id_hash = ?', session.id_hash);
}

function createParentSession(ctx: AppContext, reply: FastifyReply, credentialId: string): void {
  const raw = newToken(32);
  const now = Date.now();
  ctx.db.run(
    'INSERT INTO parent_sessions (id_hash, credential_id, created_at, expires_at, elevated_until) VALUES (?, ?, ?, ?, 0)',
    sha256Hex(raw),
    credentialId,
    now,
    now + PARENT_SESSION_TTL_MS,
  );
  appendCookie(reply, PARENT_COOKIE, raw, { maxAgeSeconds: PARENT_SESSION_TTL_MS / 1000, secure: ctx.cfg.cookieSecure });
}

function issueChallenge(
  ctx: AppContext,
  reply: FastifyReply,
  kind: string,
  challenge: string,
  sessionHash?: string,
): void {
  const raw = newToken(24);
  const now = Date.now();
  ctx.db.run(
    'INSERT INTO webauthn_challenges (id_hash, kind, challenge, session_hash, expires_at) VALUES (?, ?, ?, ?, ?)',
    sha256Hex(raw),
    kind,
    challenge,
    sessionHash ?? null,
    now + CHALLENGE_TTL_MS,
  );
  appendCookie(reply, CHALLENGE_COOKIE, raw, { maxAgeSeconds: CHALLENGE_TTL_MS / 1000, secure: ctx.cfg.cookieSecure });
}

function consumeChallenge(
  ctx: AppContext,
  req: FastifyRequest,
  reply: FastifyReply,
  kinds: string[],
  expectedSessionHash?: string,
): ChallengeRow {
  const raw = parseCookies(req)[CHALLENGE_COOKIE];
  if (!raw) {
    throw new HttpError(400, 'challenge_expired', 'Passkey request expired. Try again.');
  }
  const idHash = sha256Hex(raw);
  const row = ctx.db.get<ChallengeRow>('SELECT * FROM webauthn_challenges WHERE id_hash = ?', idHash);
  if (row) ctx.db.run('DELETE FROM webauthn_challenges WHERE id_hash = ?', idHash);
  clearCookie(reply, CHALLENGE_COOKIE, ctx.cfg.cookieSecure);
  if (!row || row.expires_at <= Date.now() || !kinds.includes(row.kind)) {
    throw new HttpError(400, 'challenge_expired', 'Passkey request expired. Try again.');
  }
  if (expectedSessionHash !== undefined && row.session_hash !== expectedSessionHash) {
    throw new HttpError(400, 'challenge_expired', 'Passkey request expired. Try again.');
  }
  return row;
}

function decodeTransports(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function toWebAuthnCredential(row: CredentialRow): WebAuthnCredential {
  return {
    id: row.id,
    publicKey: Buffer.from(row.public_key, 'base64url'),
    counter: row.counter,
    transports: decodeTransports(row.transports) as never,
  };
}

function credentialExclusions(rows: CredentialRow[]): { id: string; transports?: string[] }[] {
  return rows.map((row) => ({
    id: row.id,
    transports: decodeTransports(row.transports),
  }));
}

async function verifyRegistration(ctx: AppContext, response: unknown, expectedChallenge: string) {
  try {
    const verification = await verifyRegistrationResponse({
      response: response as RegistrationResponseJSON,
      expectedChallenge,
      expectedOrigin: ctx.cfg.publicOrigin,
      expectedRPID: ctx.cfg.rpId,
      requireUserVerification: true,
    });
    if (!verification.verified || !verification.registrationInfo) {
      throw new Error('not verified');
    }
    return verification.registrationInfo;
  } catch (err) {
    console.error('[reelgate] Passkey registration verification failed:', (err as Error).message);
    throw new HttpError(400, 'passkey_failed', 'Passkey setup failed. Try again.');
  }
}

async function verifyAuthentication(ctx: AppContext, response: AuthenticationResponseJSON, expectedChallenge: string, row: CredentialRow) {
  try {
    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: ctx.cfg.publicOrigin,
      expectedRPID: ctx.cfg.rpId,
      credential: toWebAuthnCredential(row),
      requireUserVerification: true,
    });
    if (!verification.verified) throw new Error('not verified');
    return verification.authenticationInfo;
  } catch (err) {
    console.error('[reelgate] Passkey authentication verification failed:', (err as Error).message);
    throw new HttpError(401, 'passkey_failed', 'Passkey verification failed. Try again.');
  }
}

function credentialCount(ctx: AppContext): number {
  const row = ctx.db.get<{ count: number }>('SELECT COUNT(*) AS count FROM credentials');
  return row?.count ?? 0;
}

function findWatchContext(ctx: AppContext, sessionKey: string): WatchContextRow | null {
  const row = ctx.db.get<WatchContextRow>(
    `SELECT
       ws.id AS session_id,
       ws.session_key_hash AS session_key_hash,
       ws.viewer_hash AS viewer_hash,
       ws.created_at AS session_created_at,
       ws.expires_at AS session_expires_at,
       g.id AS grant_id,
       g.video_id AS video_id,
       g.lifetime_seconds AS grant_lifetime_seconds,
       g.expires_at AS grant_expires_at,
       g.revoked_at AS grant_revoked_at,
       v.title AS title,
       v.description AS description,
       v.author AS author,
       v.duration_seconds AS duration_seconds,
       v.allow_hifi AS allow_hifi,
       v.show_description AS show_description,
       v.show_comments AS show_comments,
       v.source_id AS source_id,
       v.provider AS provider,
       v.media_path AS media_path,
       v.media_mime AS media_mime,
       v.media_bytes AS media_bytes
     FROM watch_sessions ws
     JOIN grants g ON g.id = ws.grant_id
     JOIN videos v ON v.id = g.video_id
     WHERE ws.session_key_hash = ?`,
    sha256Hex(sessionKey),
  );
  return row ?? null;
}

function requireWatchContext(ctx: AppContext, req: FastifyRequest, sessionKey: string): WatchContextRow {
  const rawViewer = parseCookies(req)[VIEWER_COOKIE];
  if (!rawViewer) {
    throw new HttpError(401, 'viewer_required', 'Open your private link again.');
  }
  const viewerHash = sha256Hex(rawViewer);
  const now = Date.now();
  const viewer = ctx.db.get<ViewerRow>('SELECT * FROM viewers WHERE id_hash = ?', viewerHash);
  if (!viewer || viewer.expires_at <= now) {
    throw new HttpError(401, 'viewer_required', 'Open your private link again.');
  }
  const row = findWatchContext(ctx, sessionKey);
  if (!row || row.session_expires_at <= now || row.viewer_hash !== viewerHash) {
    throw new HttpError(401, 'session_required', 'Open your private link again.');
  }
  if (row.grant_revoked_at !== null || row.grant_expires_at <= now) {
    throw new HttpError(410, 'link_unavailable', 'This link is no longer active.');
  }
  return row;
}

function watchStatePayload(ctx: AppContext, req: FastifyRequest, row: WatchContextRow, sessionKey: string) {
  return {
    video: {
      title: row.title,
      author: row.author,
      durationSeconds: row.duration_seconds,
      description: row.show_description ? row.description : null,
      showComments: Boolean(row.show_comments) && row.provider === 'youtube',
      provider: row.provider,
    },
    grant: {
      expiresAt: row.grant_expires_at,
      lifetimeSeconds: row.grant_lifetime_seconds,
    },
    sessionKey,
    provider: row.provider,
    allowHifi: row.provider === 'youtube' && Boolean(row.allow_hifi),
    isParent: Boolean(getParentSession(ctx, req)),
    manifestUrl: `/media/${encodeURIComponent(sessionKey)}/manifest.mpd`,
    progressiveUrl: `/media/${encodeURIComponent(sessionKey)}/progressive.mp4`,
  };
}

function parsePositiveInt(value: unknown): number {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new HttpError(404, 'not_found', 'Not found.');
  }
  return num;
}

function createGrant(
  ctx: AppContext,
  videoId: number,
  expiryDays: number,
  now = Date.now(),
): { grant: GrantRow; token: string } {
  const lifetimeSeconds = expiryDays * 24 * 60 * 60;
  const token = newToken(32);
  const expiresAt = now + lifetimeSeconds * 1000;
  const tokenEncrypted = encryptSecret(token, ctx.cfg.linkEncryptionKey);
  const result = ctx.db.run(
    'INSERT INTO grants (video_id, token_hash, token_encrypted, lifetime_seconds, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
    videoId,
    sha256Hex(token),
    tokenEncrypted,
    lifetimeSeconds,
    now,
    expiresAt,
  );
  return {
    token,
    grant: {
      id: result.lastInsertRowid,
      video_id: videoId,
      token_hash: sha256Hex(token),
      token_encrypted: tokenEncrypted,
      lifetime_seconds: lifetimeSeconds,
      created_at: now,
      expires_at: expiresAt,
      revoked_at: null,
      last_used_at: null,
    },
  };
}

type VideoProvider = 'youtube' | 'instagram' | 'facebook';

interface ParsedVideoSource {
  provider: VideoProvider;
  sourceId: string;
  canonicalUrl: string;
}

function parseVideoSource(raw: string): ParsedVideoSource {
  try {
    const { videoId } = parseYoutubeUrl(raw);
    return {
      provider: 'youtube',
      sourceId: videoId,
      canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
    };
  } catch (err) {
    if (!(err instanceof HttpError) || err.code !== 'invalid_url') throw err;
  }
  const instagram = parseInstagramUrl(raw);
  if (instagram) {
    return { provider: 'instagram', sourceId: instagram.sourceId, canonicalUrl: instagram.canonicalUrl };
  }
  const facebook = parseFacebookUrl(raw);
  if (facebook) {
    return { provider: 'facebook', sourceId: facebook.sourceId, canonicalUrl: facebook.canonicalUrl };
  }
  throw new HttpError(400, 'invalid_url', 'Paste a YouTube, Instagram, or Facebook video link.');
}

function resolveStoredMediaPath(cfg: AppConfig, relativePath: string): string | null {
  const base = path.resolve(cfg.mediaDir);
  const resolved = path.resolve(base, relativePath);
  if (!resolved.startsWith(`${base}${path.sep}`)) return null;
  return resolved;
}

async function deleteStoredMedia(ctx: AppContext, relativePath: string | null): Promise<void> {
  if (!relativePath) return;
  const resolved = resolveStoredMediaPath(ctx.cfg, relativePath);
  if (!resolved) return;
  try {
    await fs.promises.rm(resolved, { force: true });
  } catch (err) {
    console.error('[reelgate] Failed to remove stored media:', (err as Error).message);
  }
}

function parseByteRange(header: string | undefined, size: number): { start: number; end: number } | 'invalid' | null {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || size <= 0) return 'invalid';
  const [, startRaw, endRaw] = match;
  if (!startRaw && !endRaw) return 'invalid';
  if (!startRaw) {
    const suffix = Number.parseInt(endRaw, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number.parseInt(startRaw, 10);
  if (!Number.isFinite(start) || start < 0 || start >= size) return 'invalid';
  let end = size - 1;
  if (endRaw) {
    const parsedEnd = Number.parseInt(endRaw, 10);
    if (!Number.isFinite(parsedEnd) || parsedEnd < start) return 'invalid';
    end = Math.min(parsedEnd, size - 1);
  }
  return { start, end };
}

async function serveLocalMedia(
  ctx: AppContext,
  req: FastifyRequest,
  reply: FastifyReply,
  row: WatchContextRow,
): Promise<void> {
  if (!row.media_path) {
    throw new HttpError(404, 'playback_unavailable', 'Playback is unavailable. Reload the page.');
  }
  const filePath = resolveStoredMediaPath(ctx.cfg, row.media_path);
  if (!filePath) {
    throw new HttpError(404, 'playback_unavailable', 'Playback is unavailable. Reload the page.');
  }
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    throw new HttpError(410, 'playback_unavailable', 'Playback is unavailable. Reload the page.');
  }
  if (!stat.isFile() || stat.size <= 0) {
    throw new HttpError(410, 'playback_unavailable', 'Playback is unavailable. Reload the page.');
  }
  const size = stat.size;
  const range = parseByteRange(typeof req.headers.range === 'string' ? req.headers.range : undefined, size);
  if (range === 'invalid') {
    reply.hijack();
    reply.raw.writeHead(416, {
      'content-range': `bytes */${size}`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    reply.raw.end();
    return;
  }
  const start = range ? range.start : 0;
  const end = range ? range.end : size - 1;
  const status = range ? 206 : 200;
  const headers: Record<string, string> = {
    'content-type': row.media_mime || 'video/mp4',
    'content-length': String(end - start + 1),
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'cross-origin-resource-policy': 'same-origin',
  };
  if (range) headers['content-range'] = `bytes ${start}-${end}/${size}`;

  reply.hijack();
  const raw = reply.raw;
  raw.writeHead(status, headers);
  if (req.method === 'HEAD') {
    raw.end();
    return;
  }
  const stream = fs.createReadStream(filePath, { start, end });
  raw.on('close', () => stream.destroy());
  raw.on('error', () => stream.destroy());
  stream.on('error', () => {
    if (!raw.destroyed) raw.destroy();
  });
  stream.pipe(raw);
}

function linkResponse(ctx: AppContext, token: string) {
  return {
    url: `${ctx.cfg.publicOrigin}/w/#${token}`,
    path: `/w/#${token}`,
  };
}

function approvalResponse(ctx: AppContext, video: VideoRow, grant: GrantRow, token: string) {
  return {
    video: {
      id: video.id,
      title: video.title,
      author: video.author,
      durationSeconds: video.duration_seconds,
      provider: video.provider,
      allowHifi: video.provider === 'youtube' && Boolean(video.allow_hifi),
      mediaBytes: video.media_bytes,
      showDescription: Boolean(video.show_description),
      showComments: video.provider === 'youtube' && Boolean(video.show_comments),
      createdAt: video.created_at,
    },
    grant: {
      id: grant.id,
      lifetimeSeconds: grant.lifetime_seconds,
      expiresAt: grant.expires_at,
    },
    link: linkResponse(ctx, token),
  };
}

const setupOptionsSchema = z.object({ setupCode: z.string().min(1).max(200) });
const verifyBodySchema = z.object({ response: z.any() });
const approveSchema = z.object({
  url: z.string().trim().min(1).max(2048),
  expiryDays: z.coerce.number().int().min(1).max(365).default(7),
  allowHifi: z.boolean().default(false),
  showDescription: z.boolean().default(false),
  showComments: z.boolean().default(false),
});
const newLinkSchema = z.object({ expiryDays: z.coerce.number().int().min(1).max(365).default(7) });
const redeemSchema = z.object({ token: z.string().min(20).max(256) });
const watchSessionSchema = z.object({ sessionKey: z.string().min(20).max(256) });

const CONTENT_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
};

async function serveStaticFile(
  reply: FastifyReply,
  filePath: string,
  contentType: string,
  cacheControl: string,
): Promise<void> {
  let data: Buffer;
  try {
    data = await fs.promises.readFile(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new HttpError(404, 'not_found', 'Not found.');
    }
    throw err;
  }
  reply.header('cache-control', cacheControl);
  reply.type(contentType);
  reply.send(data);
}

async function refreshTrackUpstream(
  ctx: AppContext,
  track: PlaybackTrackRow,
  sourceId: string,
): Promise<void> {
  const player = await getVideoData(ctx.cfg, sourceId, { force: true });
  const found = resolveTrackUpstream(player, track.kind, track.itag);
  if (!found) {
    throw new HttpError(502, 'playback_unavailable', 'Playback is unavailable. Reload the page.');
  }
  const expiresAt = trackExpiryFromUrl(found.url);
  ctx.db.run(
    'UPDATE playback_tracks SET upstream_url = ?, mime = ?, expires_at = ? WHERE id = ?',
    found.url,
    found.mime,
    expiresAt,
    track.id,
  );
  track.upstream_url = found.url;
  track.mime = found.mime;
  track.expires_at = expiresAt;
}

async function tryRefreshTrackUpstream(
  ctx: AppContext,
  track: PlaybackTrackRow,
  sourceId: string,
): Promise<boolean> {
  try {
    await refreshTrackUpstream(ctx, track, sourceId);
    return true;
  } catch (err) {
    console.error('[reelgate] Media URL refresh failed:', (err as Error).message);
    return false;
  }
}

async function proxyMedia(
  ctx: AppContext,
  req: FastifyRequest,
  reply: FastifyReply,
  track: PlaybackTrackRow,
  row: WatchContextRow,
): Promise<void> {
  const range = typeof req.headers.range === 'string' ? req.headers.range : undefined;
  const method = req.method === 'HEAD' ? 'HEAD' : 'GET';

  let refreshed = false;
  if (track.expires_at <= Date.now() || !isAllowedMediaUrl(track.upstream_url, ctx.cfg)) {
    const ok = await tryRefreshTrackUpstream(ctx, track, row.source_id);
    if (!ok) {
      throw new HttpError(502, 'playback_unavailable', 'Playback is unavailable. Reload the page.');
    }
    refreshed = true;
  }

  let sameUrlRetries = 0;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    let handle;
    try {
      handle = await openUpstreamStream(ctx.cfg, track.upstream_url, { method, range }, 25_000);
    } catch (err) {
      console.error('[reelgate] Media upstream request failed:', (err as Error).message);
      throw new HttpError(502, 'playback_unavailable', 'Playback is unavailable. Reload the page.');
    }

    const { req: upstreamReq, res: upstreamRes } = handle;
    const status = upstreamRes.statusCode ?? 502;
    const authFailure = status === 401 || status === 403 || status === 410;
    const transient = authFailure || status === 429 || (status >= 500 && status < 600);

    if (transient) {
      upstreamRes.resume();
      upstreamReq.destroy();
      if (authFailure && !refreshed) {
        refreshed = true;
        const ok = await tryRefreshTrackUpstream(ctx, track, row.source_id);
        if (!ok) {
          throw new HttpError(502, 'playback_unavailable', 'Playback is unavailable. Reload the page.');
        }
        await new Promise((resolve) => setTimeout(resolve, 350));
        continue;
      }
      if (sameUrlRetries < 2) {
        sameUrlRetries += 1;
        await new Promise((resolve) => setTimeout(resolve, sameUrlRetries === 1 ? 500 : 1000));
        continue;
      }
      console.error(`[reelgate] Media upstream returned HTTP ${status} after retries`);
      throw new HttpError(502, 'playback_unavailable', 'Playback is unavailable. Reload the page.');
    }

    if (status !== 200 && status !== 206) {
      upstreamRes.resume();
      upstreamReq.destroy();
      console.error(`[reelgate] Media upstream returned HTTP ${status}`);
      throw new HttpError(502, 'playback_unavailable', 'Playback is unavailable. Reload the page.');
    }

    const headersOut: Record<string, string> = {
      'content-type': typeof upstreamRes.headers['content-type'] === 'string'
        ? upstreamRes.headers['content-type']
        : track.mime,
      'accept-ranges': typeof upstreamRes.headers['accept-ranges'] === 'string'
        ? upstreamRes.headers['accept-ranges']
        : 'bytes',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': 'same-origin',
    };
    for (const key of ['content-length', 'content-range', 'last-modified'] as const) {
      const value = upstreamRes.headers[key];
      if (typeof value === 'string') headersOut[key] = value;
    }

    reply.hijack();
    const raw = reply.raw;

    if (method === 'HEAD') {
      raw.writeHead(status, headersOut);
      upstreamRes.resume();
      upstreamReq.destroy();
      raw.end();
      return;
    }

    raw.writeHead(status, headersOut);
    raw.on('close', () => {
      if (!upstreamRes.complete) upstreamReq.destroy();
    });
    raw.on('error', () => upstreamReq.destroy());
    upstreamRes.on('error', () => {
      if (!raw.destroyed) raw.destroy();
    });
    upstreamRes.on('aborted', () => {
      if (!raw.destroyed) raw.destroy();
    });
    upstreamRes.pipe(raw);
    return;
  }

  throw new HttpError(502, 'playback_unavailable', 'Playback is unavailable. Reload the page.');
}

export function buildApp(cfg: AppConfig): { app: FastifyInstance; db: Db } {
  const db = new Db(cfg.dbPath);
  const app = Fastify({ logger: false, bodyLimit: 128 * 1024, trustProxy: false });
  const ctx: AppContext = { cfg, db, app };

  app.addHook('onRequest', async (req, reply) => {
    reply.header('content-security-policy', securityPolicy);
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    reply.header('cross-origin-opener-policy', 'same-origin');
    reply.header('cross-origin-resource-policy', 'same-origin');
    reply.header('x-robots-tag', 'noindex, nofollow, noarchive');
    if (cfg.cookieSecure) {
      reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    }
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const origin = req.headers.origin;
      if (origin && origin !== cfg.publicOrigin) {
        throw new HttpError(403, 'bad_origin', 'Request origin not allowed.');
      }
    }
    if (req.url.startsWith('/api/')) {
      reply.header('cache-control', 'no-store');
    }
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.status).send({ error: err.message, code: err.code });
    }
    if (err instanceof ZodError) {
      return reply.code(400).send({ error: 'Invalid request.', code: 'invalid_request' });
    }
    if ((err as { statusCode?: number }).statusCode === 400) {
      return reply.code(400).send({ error: 'Invalid request.', code: 'invalid_request' });
    }
    console.error('[reelgate] Unhandled error:', (err as Error).message);
    return reply.code(500).send({ error: 'Something went wrong.', code: 'internal' });
  });

  app.get('/api/health', async () => ({ ok: true }));

  // ---- Authentication and parent passkeys ----

  app.get('/api/auth/status', async (req) => {
    return {
      hasPasskeys: credentialCount(ctx) > 0,
      signedIn: Boolean(getParentSession(ctx, req)),
    };
  });

  app.post('/api/auth/setup/options', async (req, reply) => {
    if (credentialCount(ctx) > 0) {
      throw new HttpError(403, 'setup_complete', 'Parent setup is already complete.');
    }
    const body = setupOptionsSchema.parse(req.body ?? {});
    if (!constantTimeEqual(body.setupCode.trim(), cfg.setupCode)) {
      throw new HttpError(403, 'invalid_setup_code', 'That setup code does not match.');
    }
    const options = await generateRegistrationOptions({
      rpName: cfg.rpName,
      rpID: cfg.rpId,
      userName: 'parent',
      userDisplayName: 'Parent',
      userID: PARENT_USER_ID,
      timeout: 60_000,
      attestationType: 'none',
      excludeCredentials: [],
      authenticatorSelection: {
        residentKey: 'required',
        userVerification: 'required',
      },
    });
    issueChallenge(ctx, reply, 'setup', options.challenge);
    return options;
  });

  app.post('/api/auth/setup/verify', async (req, reply) => {
    const body = verifyBodySchema.parse(req.body ?? {});
    const challenge = consumeChallenge(ctx, req, reply, ['setup']);
    if (credentialCount(ctx) > 0) {
      throw new HttpError(403, 'setup_complete', 'Parent setup is already complete.');
    }
    const info = await verifyRegistration(ctx, body.response, challenge.challenge);
    const credential = info.credential;
    const transports = credential.transports ?? (body.response as { response?: { transports?: string[] } })?.response?.transports ?? [];
    const now = Date.now();
    db.transaction(() => {
      if (credentialCount(ctx) > 0) {
        throw new HttpError(403, 'setup_complete', 'Parent setup is already complete.');
      }
      db.run(
        'INSERT INTO credentials (id, public_key, counter, transports, device_type, backed_up, label, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        credential.id,
        Buffer.from(credential.publicKey).toString('base64url'),
        credential.counter,
        JSON.stringify(transports),
        info.credentialDeviceType,
        info.credentialBackedUp ? 1 : 0,
        'Parent passkey',
        now,
        now,
      );
    });
    createParentSession(ctx, reply, credential.id);
    return { ok: true };
  });

  app.post('/api/auth/login/options', async (_req, reply) => {
    if (credentialCount(ctx) === 0) {
      throw new HttpError(400, 'setup_required', 'Set up the first parent passkey first.');
    }
    const options = await generateAuthenticationOptions({
      rpID: cfg.rpId,
      timeout: 60_000,
      userVerification: 'required',
    });
    issueChallenge(ctx, reply, 'login', options.challenge);
    return options;
  });

  app.post('/api/auth/login/verify', async (req, reply) => {
    const body = verifyBodySchema.parse(req.body ?? {});
    const challenge = consumeChallenge(ctx, req, reply, ['login']);
    const response = body.response as AuthenticationResponseJSON | undefined;
    if (!response || typeof response.id !== 'string') {
      throw new HttpError(400, 'passkey_failed', 'Passkey verification failed. Try again.');
    }
    const credentialRow = db.get<CredentialRow>('SELECT * FROM credentials WHERE id = ?', response.id);
    if (!credentialRow) {
      throw new HttpError(401, 'passkey_failed', 'Passkey verification failed. Try again.');
    }
    const authInfo = await verifyAuthentication(ctx, response, challenge.challenge, credentialRow);
    const now = Date.now();
    db.run('UPDATE credentials SET counter = ?, last_used_at = ? WHERE id = ?', authInfo.newCounter, now, credentialRow.id);
    createParentSession(ctx, reply, credentialRow.id);
    return { ok: true };
  });

  app.post('/api/auth/add-passkey/options', async (req, reply) => {
    const session = requireElevation(ctx, req);
    consumeElevation(ctx, session);
    const credentials = db.all<CredentialRow>('SELECT * FROM credentials ORDER BY created_at ASC');
    const options = await generateRegistrationOptions({
      rpName: cfg.rpName,
      rpID: cfg.rpId,
      userName: 'parent',
      userDisplayName: 'Parent',
      userID: PARENT_USER_ID,
      timeout: 60_000,
      attestationType: 'none',
      excludeCredentials: credentialExclusions(credentials),
      authenticatorSelection: {
        residentKey: 'required',
        userVerification: 'required',
      },
    });
    issueChallenge(ctx, reply, 'add', options.challenge, session.id_hash);
    return options;
  });

  app.post('/api/auth/add-passkey/verify', async (req, reply) => {
    const session = requireParentSession(ctx, req);
    const body = verifyBodySchema.parse(req.body ?? {});
    const challenge = consumeChallenge(ctx, req, reply, ['add'], session.id_hash);
    const info = await verifyRegistration(ctx, body.response, challenge.challenge);
    const credential = info.credential;
    const transports = credential.transports ?? (body.response as { response?: { transports?: string[] } })?.response?.transports ?? [];
    const now = Date.now();
    try {
      db.run(
        'INSERT INTO credentials (id, public_key, counter, transports, device_type, backed_up, label, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        credential.id,
        Buffer.from(credential.publicKey).toString('base64url'),
        credential.counter,
        JSON.stringify(transports),
        info.credentialDeviceType,
        info.credentialBackedUp ? 1 : 0,
        'Additional passkey',
        now,
        now,
      );
    } catch {
      throw new HttpError(400, 'passkey_failed', 'That passkey is already registered.');
    }
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const raw = parseCookies(req)[PARENT_COOKIE];
    if (raw) db.run('DELETE FROM parent_sessions WHERE id_hash = ?', sha256Hex(raw));
    clearCookie(reply, PARENT_COOKIE, cfg.cookieSecure);
    return { ok: true };
  });

  app.post('/api/parent/confirm/options', async (req, reply) => {
    const session = requireParentSession(ctx, req);
    const credentials = db.all<CredentialRow>('SELECT * FROM credentials ORDER BY created_at ASC');
    if (credentials.length === 0) {
      throw new HttpError(400, 'setup_required', 'No parent passkey is registered.');
    }
    const options = await generateAuthenticationOptions({
      rpID: cfg.rpId,
      allowCredentials: credentialExclusions(credentials) as never,
      timeout: 60_000,
      userVerification: 'required',
    });
    issueChallenge(ctx, reply, 'stepup', options.challenge, session.id_hash);
    return options;
  });

  app.post('/api/parent/confirm/verify', async (req, reply) => {
    const session = requireParentSession(ctx, req);
    const body = verifyBodySchema.parse(req.body ?? {});
    const challenge = consumeChallenge(ctx, req, reply, ['stepup'], session.id_hash);
    const response = body.response as AuthenticationResponseJSON | undefined;
    if (!response || typeof response.id !== 'string') {
      throw new HttpError(400, 'passkey_failed', 'Passkey verification failed. Try again.');
    }
    const credentialRow = db.get<CredentialRow>('SELECT * FROM credentials WHERE id = ?', response.id);
    if (!credentialRow) {
      throw new HttpError(401, 'passkey_failed', 'Passkey verification failed. Try again.');
    }
    const authInfo = await verifyAuthentication(ctx, response, challenge.challenge, credentialRow);
    const now = Date.now();
    const elevatedUntil = now + ELEVATED_WINDOW_MS;
    db.run('UPDATE credentials SET counter = ?, last_used_at = ? WHERE id = ?', authInfo.newCounter, now, credentialRow.id);
    db.run('UPDATE parent_sessions SET elevated_until = ? WHERE id_hash = ?', elevatedUntil, session.id_hash);
    return { ok: true, elevatedUntil };
  });

  // ---- Parent dashboard and management ----

  app.get('/api/parent/dashboard', async (req) => {
    requireParentSession(ctx, req);
    const now = Date.now();
    const videos = db.all<VideoRow>('SELECT * FROM videos ORDER BY created_at DESC, id DESC');
    const grants = db.all<GrantRow>('SELECT * FROM grants ORDER BY created_at DESC, id DESC');
    const passkeys = db.all<CredentialRow>('SELECT * FROM credentials ORDER BY created_at ASC');
    const linksByVideo = new Map<number, GrantRow[]>();
    for (const grant of grants) {
      const list = linksByVideo.get(grant.video_id) ?? [];
      list.push(grant);
      linksByVideo.set(grant.video_id, list);
    }
    const storageUsed = videos.reduce((total, video) => total + (video.media_bytes || 0), 0);
    return {
      serverNow: now,
      storage: { usedBytes: storageUsed, quotaBytes: cfg.mediaQuotaBytes },
      passkeys: passkeys.map((p) => ({ createdAt: p.created_at, lastUsedAt: p.last_used_at, label: p.label })),
      videos: videos.map((video) => ({
        id: video.id,
        title: video.title,
        author: video.author,
        durationSeconds: video.duration_seconds,
        provider: video.provider,
        allowHifi: video.provider === 'youtube' && Boolean(video.allow_hifi),
        mediaBytes: video.media_bytes,
        showDescription: Boolean(video.show_description),
        showComments: video.provider === 'youtube' && Boolean(video.show_comments),
        createdAt: video.created_at,
        links: (linksByVideo.get(video.id) ?? []).map((grant) => {
          const active = grant.revoked_at === null && grant.expires_at > now;
          let url: string | undefined;
          if (active && grant.token_encrypted) {
            const token = decryptSecret(grant.token_encrypted, cfg.linkEncryptionKey);
            if (token) url = linkResponse(ctx, token).url;
          }
          return {
            id: grant.id,
            lifetimeSeconds: grant.lifetime_seconds,
            createdAt: grant.created_at,
            expiresAt: grant.expires_at,
            revokedAt: grant.revoked_at,
            active,
            url,
          };
        }),
      })),
    };
  });

  app.post('/api/parent/videos', async (req, reply) => {
    const body = approveSchema.parse(req.body ?? {});
    const source = parseVideoSource(body.url);
    const session = requireElevation(ctx, req);
    consumeElevation(ctx, session);
    const now = Date.now();
    const expiryDays = body.expiryDays;

    if (source.provider === 'instagram' || source.provider === 'facebook') {
      const storedProvider = source.provider;
      return await withMediaImportLock(async () => {
        const used = db.get<{ total: number }>('SELECT COALESCE(SUM(media_bytes), 0) AS total FROM videos WHERE media_bytes > 0')?.total ?? 0;
        if (used >= cfg.mediaQuotaBytes) {
          throw new HttpError(409, 'storage_full', 'Storage is full. Remove an approved video first.');
        }
        const imported = await downloadStoredVideo(cfg, storedProvider, {
          sourceId: source.sourceId,
          canonicalUrl: source.canonicalUrl,
        });
        try {
          const usedNow =
            db.get<{ total: number }>('SELECT COALESCE(SUM(media_bytes), 0) AS total FROM videos WHERE media_bytes > 0')?.total ?? 0;
          if (usedNow + imported.mediaBytes > cfg.mediaQuotaBytes) {
            throw new HttpError(409, 'storage_full', 'Storage is full. Remove an approved video first.');
          }
          let createdVideo: VideoRow | null = null;
          let createdGrant: GrantRow | null = null;
          let token = '';
          db.transaction(() => {
            const videoResult = db.run(
              `INSERT INTO videos (source_id, provider, title, description, author, duration_seconds, allow_hifi, media_path, media_bytes, media_mime, show_description, show_comments, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 0, ?, ?)`,
              source.sourceId,
              storedProvider,
              imported.title,
              imported.description,
              imported.author,
              imported.durationSeconds,
              imported.mediaRelPath,
              imported.mediaBytes,
              imported.mediaMime,
              body.showDescription ? 1 : 0,
              now,
              now,
            );
            const videoRow = db.get<VideoRow>('SELECT * FROM videos WHERE id = ?', videoResult.lastInsertRowid);
            if (!videoRow) throw new Error('failed to load new video');
            const created = createGrant(ctx, videoRow.id, expiryDays, now);
            createdVideo = videoRow;
            createdGrant = created.grant;
            token = created.token;
          });
          reply.code(201);
          return approvalResponse(ctx, createdVideo!, createdGrant!, token);
        } catch (err) {
          await deleteStoredMedia(ctx, imported.mediaRelPath);
          throw err;
        }
      });
    }

    const player = await getVideoData(cfg, source.sourceId);
    assertPlayable(player);
    const metadata = extractMetadata(player);
    let createdVideo: VideoRow | null = null;
    let createdGrant: GrantRow | null = null;
    let token = '';

    db.transaction(() => {
      const videoResult = db.run(
        `INSERT INTO videos (source_id, provider, title, description, author, duration_seconds, allow_hifi, media_path, media_bytes, media_mime, show_description, show_comments, created_at, updated_at)
         VALUES (?, 'youtube', ?, ?, ?, ?, ?, NULL, 0, NULL, ?, ?, ?, ?)`,
        source.sourceId,
        metadata.title,
        metadata.description,
        metadata.author,
        metadata.durationSeconds,
        body.allowHifi ? 1 : 0,
        body.showDescription ? 1 : 0,
        body.showComments ? 1 : 0,
        now,
        now,
      );
      const videoRow = db.get<VideoRow>('SELECT * FROM videos WHERE id = ?', videoResult.lastInsertRowid);
      if (!videoRow) throw new Error('failed to load new video');
      const created = createGrant(ctx, videoRow.id, expiryDays, now);
      createdVideo = videoRow;
      createdGrant = created.grant;
      token = created.token;
    });

    reply.code(201);
    return approvalResponse(ctx, createdVideo!, createdGrant!, token);
  });

  app.post('/api/parent/videos/:videoId/links', async (req, reply) => {
    const videoId = parsePositiveInt((req.params as Record<string, string>).videoId);
    const body = newLinkSchema.parse(req.body ?? {});
    const session = requireElevation(ctx, req);
    consumeElevation(ctx, session);
    const video = db.get<VideoRow>('SELECT * FROM videos WHERE id = ?', videoId);
    if (!video) throw new HttpError(404, 'not_found', 'Video not found.');
    const created = createGrant(ctx, video.id, body.expiryDays);
    reply.code(201);
    return {
      grant: {
        id: created.grant.id,
        lifetimeSeconds: created.grant.lifetime_seconds,
        expiresAt: created.grant.expires_at,
      },
      link: linkResponse(ctx, created.token),
    };
  });

  app.post('/api/parent/grants/:grantId/extend', async (req, reply) => {
    const grantId = parsePositiveInt((req.params as Record<string, string>).grantId);
    const session = requireElevation(ctx, req);
    consumeElevation(ctx, session);
    const grant = db.get<GrantRow>('SELECT * FROM grants WHERE id = ?', grantId);
    if (!grant) throw new HttpError(404, 'not_found', 'Link not found.');
    if (grant.revoked_at !== null) {
      throw new HttpError(409, 'link_revoked', 'Removed links cannot be extended.');
    }
    const now = Date.now();
    const newExpiry = Math.max(grant.expires_at, now) + grant.lifetime_seconds * 1000;
    db.run('UPDATE grants SET expires_at = ? WHERE id = ?', newExpiry, grant.id);
    return { ok: true, expiresAt: newExpiry };
  });

  app.post('/api/parent/grants/:grantId/revoke', async (req, reply) => {
    const grantId = parsePositiveInt((req.params as Record<string, string>).grantId);
    const session = requireElevation(ctx, req);
    consumeElevation(ctx, session);
    const grant = db.get<GrantRow>('SELECT * FROM grants WHERE id = ?', grantId);
    if (!grant) throw new HttpError(404, 'not_found', 'Link not found.');
    const revokedAt = grant.revoked_at ?? Date.now();
    db.run('UPDATE grants SET revoked_at = ? WHERE id = ?', revokedAt, grant.id);
    return { ok: true, revokedAt };
  });

  app.delete('/api/parent/videos/:videoId', async (req) => {
    const videoId = parsePositiveInt((req.params as Record<string, string>).videoId);
    const session = requireElevation(ctx, req);
    consumeElevation(ctx, session);
    const video = db.get<VideoRow>('SELECT * FROM videos WHERE id = ?', videoId);
    if (!video) throw new HttpError(404, 'not_found', 'Video not found.');
    db.run('DELETE FROM videos WHERE id = ?', video.id);
    await deleteStoredMedia(ctx, video.media_path);
    return { ok: true };
  });

  // ---- Child watch endpoints ----

  app.post('/api/watch/redeem', async (req, reply) => {
    const { token } = redeemSchema.parse(req.body ?? {});
    const now = Date.now();
    const grant = db.get<GrantRow>('SELECT * FROM grants WHERE token_hash = ?', sha256Hex(token));
    if (!grant || grant.revoked_at !== null || grant.expires_at <= now) {
      throw new HttpError(401, 'link_unavailable', 'This link is no longer active.');
    }

    const cookies = parseCookies(req);
    const currentViewerToken = cookies[VIEWER_COOKIE];
    const currentViewer = currentViewerToken
      ? db.get<ViewerRow>('SELECT * FROM viewers WHERE id_hash = ?', sha256Hex(currentViewerToken))
      : undefined;
    let viewerHash: string;
    if (currentViewerToken && currentViewer && currentViewer.expires_at > now) {
      viewerHash = currentViewer.id_hash;
    } else {
      const rawViewer = newToken(32);
      viewerHash = sha256Hex(rawViewer);
      db.run('INSERT INTO viewers (id_hash, created_at, expires_at) VALUES (?, ?, ?)', viewerHash, now, now + VIEWER_TTL_MS);
      appendCookie(reply, VIEWER_COOKIE, rawViewer, { maxAgeSeconds: VIEWER_TTL_MS / 1000, secure: cfg.cookieSecure });
    }

    const sessionKey = newToken(32);
    db.run(
      'INSERT INTO watch_sessions (viewer_hash, grant_id, session_key_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
      viewerHash,
      grant.id,
      sha256Hex(sessionKey),
      now,
      now + WATCH_SESSION_TTL_MS,
    );
    db.run('UPDATE grants SET last_used_at = ? WHERE id = ?', now, grant.id);

    const row = findWatchContext(ctx, sessionKey);
    if (!row) throw new Error('failed to load watch context');
    return watchStatePayload(ctx, req, row, sessionKey);
  });

  app.get('/api/watch/state', async (req) => {
    const key = String((req.query as Record<string, unknown> | undefined)?.key ?? '');
    const row = requireWatchContext(ctx, req, key);
    return watchStatePayload(ctx, req, row, key);
  });

  app.post('/api/watch/extend', async (req) => {
    const { sessionKey } = watchSessionSchema.parse(req.body ?? {});
    const row = requireWatchContext(ctx, req, sessionKey);
    const session = requireElevation(ctx, req);
    consumeElevation(ctx, session);
    const newExpiry = Math.max(row.grant_expires_at, Date.now()) + row.grant_lifetime_seconds * 1000;
    db.run('UPDATE grants SET expires_at = ? WHERE id = ? AND revoked_at IS NULL', newExpiry, row.grant_id);
    return { ok: true, expiresAt: newExpiry };
  });

  app.post('/api/watch/revoke', async (req) => {
    const { sessionKey } = watchSessionSchema.parse(req.body ?? {});
    const row = requireWatchContext(ctx, req, sessionKey);
    const session = requireElevation(ctx, req);
    consumeElevation(ctx, session);
    db.run('UPDATE grants SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', Date.now(), row.grant_id);
    return { ok: true };
  });

  app.get('/api/watch/comments', async (req) => {
    const key = String((req.query as Record<string, unknown> | undefined)?.key ?? '');
    const row = requireWatchContext(ctx, req, key);
    if (!row.show_comments || row.provider !== 'youtube') {
      throw new HttpError(404, 'comments_disabled', 'Comments are not enabled for this video.');
    }
    const now = Date.now();
    const cached = db.get<CommentCacheRow>('SELECT * FROM comments_cache WHERE youtube_id = ?', row.source_id);
    if (cached && cached.expires_at > now) {
      try {
        return { comments: JSON.parse(cached.payload) as unknown };
      } catch {
        // refetch below
      }
    }
    try {
      const raw = await fetchVideoComments(cfg, row.source_id);
      const comments = raw
        .slice(0, 20)
        .map((comment: { author: string; text: string }) => ({
          author: sanitizeSingleLine(comment.author, 80) || 'Viewer',
          text: sanitizePlainText(comment.text, 1000),
        }))
        .filter((comment) => comment.text.length > 0);
      db.run(
        `INSERT INTO comments_cache (youtube_id, payload, fetched_at, expires_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(youtube_id) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at, expires_at = excluded.expires_at`,
        row.source_id,
        JSON.stringify(comments),
        now,
        now + COMMENTS_TTL_MS,
      );
      return { comments };
    } catch {
      return { comments: [], unavailable: true };
    }
  });

  // ---- Opaque, session-bound media proxy ----

  app.get('/media/:key/manifest.mpd', async (req, reply) => {
    const key = (req.params as Record<string, string>).key ?? '';
    const row = requireWatchContext(ctx, req, key);
    if (row.provider !== 'youtube') {
      throw new HttpError(404, 'not_found', 'Not found.');
    }
    const query = req.query as Record<string, unknown> | undefined;
    const modeRaw = String(query?.mode ?? 'mp4').toLowerCase();
    if (modeRaw !== 'mp4' && modeRaw !== 'webm') {
      throw new HttpError(400, 'invalid_mode', 'Invalid playback mode.');
    }
    const mode = modeRaw;
    const hifiRaw = String(query?.hifi ?? '0').toLowerCase();
    const hifi = hifiRaw === '1' || hifiRaw === 'true';
    if (hifi && mode !== 'webm') {
      throw new HttpError(400, 'invalid_mode', 'Invalid playback mode.');
    }
    if (hifi && !row.allow_hifi) {
      throw new HttpError(403, 'hifi_not_allowed', 'High quality is not enabled for this link.');
    }
    const maxHeight = hifi ? 2160 : 1080;
    const player = await getVideoData(cfg, row.source_id);
    if (player.playabilityStatus?.status !== 'OK') {
      throw new HttpError(502, 'playback_unavailable', 'Playback is unavailable. Reload the page.');
    }
    await prepareDashFormats(cfg, player, mode, maxHeight);
    const now = Date.now();
    const sessionId = row.session_id;
    const xml = buildDashManifest({
      player,
      mode,
      maxHeight,
      basePath: `/media/${encodeURIComponent(key)}`,
      createTrack: (track) => {
        const token = newToken(24);
        db.run(
          'INSERT INTO playback_tracks (session_id, track_hash, kind, format, upstream_url, itag, mime, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          sessionId,
          sha256Hex(token),
          track.kind,
          track.format,
          track.upstreamUrl,
          track.itag,
          track.mime,
          track.expiresAt,
          now,
        );
        return token;
      },
    });
    reply.header('cache-control', 'no-store');
    reply.type('application/dash+xml; charset=utf-8');
    return xml;
  });

  app.get('/media/:key/progressive.mp4', async (req, reply) => {
    const key = (req.params as Record<string, string>).key ?? '';
    const row = requireWatchContext(ctx, req, key);
    if (row.provider !== 'youtube') {
      await serveLocalMedia(ctx, req, reply, row);
      return;
    }
    const now = Date.now();
    let track = db.get<PlaybackTrackRow>(
      "SELECT * FROM playback_tracks WHERE session_id = ? AND track_hash = 'progressive'",
      row.session_id,
    );
    if (!track) {
      const player = await getVideoData(cfg, row.source_id);
      if (player.playabilityStatus?.status !== 'OK') {
        throw new HttpError(502, 'playback_unavailable', 'Playback is unavailable. Reload the page.');
      }
      const selection = selectProgressiveFormat(player, now);
      if (!selection) {
        throw new HttpError(502, 'playback_unavailable', 'Playback is unavailable in this browser.');
      }
      db.run(
        `INSERT INTO playback_tracks (session_id, track_hash, kind, format, upstream_url, itag, mime, expires_at, created_at)
         VALUES (?, 'progressive', 'progressive', 'progressive', ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, track_hash) DO UPDATE SET
           upstream_url = excluded.upstream_url,
           itag = excluded.itag,
           mime = excluded.mime,
           expires_at = excluded.expires_at,
           created_at = excluded.created_at`,
        row.session_id,
        selection.upstreamUrl,
        selection.itag,
        selection.mime,
        selection.expiresAt,
        now,
      );
      track = db.get<PlaybackTrackRow>(
        "SELECT * FROM playback_tracks WHERE session_id = ? AND track_hash = 'progressive'",
        row.session_id,
      );
      if (!track) throw new HttpError(502, 'playback_unavailable', 'Playback is unavailable in this browser.');
    }
    await proxyMedia(ctx, req, reply, track, row);
  });

  app.get('/media/:key/t/:track', async (req, reply) => {
    const params = req.params as Record<string, string>;
    const key = params.key ?? '';
    const token = params.track ?? '';
    const row = requireWatchContext(ctx, req, key);
    const track = db.get<PlaybackTrackRow>(
      'SELECT * FROM playback_tracks WHERE session_id = ? AND track_hash = ?',
      row.session_id,
      sha256Hex(token),
    );
    if (!track) {
      throw new HttpError(404, 'track_not_found', 'Playback is unavailable. Reload the page.');
    }
    await proxyMedia(ctx, req, reply, track, row);
  });

  // ---- Static pages ----

  const staticRoot = path.resolve(cfg.staticDir);
  const assetRoot = path.resolve(staticRoot, 'assets');

  app.get('/assets/*', async (req, reply) => {
    const wildcard = (req.params as Record<string, string>)['*'] ?? '';
    let clean: string;
    try {
      clean = decodeURIComponent(wildcard);
    } catch {
      throw new HttpError(404, 'not_found', 'Not found.');
    }
    if (!clean || clean.includes('\0')) throw new HttpError(404, 'not_found', 'Not found.');
    const filePath = path.resolve(assetRoot, clean);
    if (!filePath.startsWith(`${assetRoot}${path.sep}`)) throw new HttpError(404, 'not_found', 'Not found.');
    const extension = path.extname(filePath).toLowerCase();
    const contentType = CONTENT_TYPES[extension];
    if (!contentType) throw new HttpError(404, 'not_found', 'Not found.');
    await serveStaticFile(reply, filePath, contentType, 'public, max-age=31536000, immutable');
  });

  app.get('/favicon.svg', async (_req, reply) => {
    await serveStaticFile(reply, path.resolve(staticRoot, 'favicon.svg'), 'image/svg+xml', 'public, max-age=86400');
  });

  app.get('/robots.txt', async (_req, reply) => {
    reply.type('text/plain; charset=utf-8').header('cache-control', 'public, max-age=86400');
    reply.send('User-agent: *\nDisallow: /\n');
  });

  const htmlHeaders = 'no-cache, no-store, must-revalidate';
  app.get('/', async (_req, reply) => {
    await serveStaticFile(reply, path.resolve(staticRoot, 'index.html'), 'text/html; charset=utf-8', htmlHeaders);
  });
  app.get('/parent', async (_req, reply) => {
    await serveStaticFile(reply, path.resolve(staticRoot, 'parent.html'), 'text/html; charset=utf-8', htmlHeaders);
  });
  app.get('/parent/', async (_req, reply) => {
    await serveStaticFile(reply, path.resolve(staticRoot, 'parent.html'), 'text/html; charset=utf-8', htmlHeaders);
  });
  const watchHtml = path.resolve(staticRoot, 'w/index.html');
  app.get('/w', async (_req, reply) => {
    await serveStaticFile(reply, watchHtml, 'text/html; charset=utf-8', htmlHeaders);
  });
  app.get('/w/', async (_req, reply) => {
    await serveStaticFile(reply, watchHtml, 'text/html; charset=utf-8', htmlHeaders);
  });

  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/') || req.url.startsWith('/media/')) {
      return reply.code(404).send({ error: 'Not found.', code: 'not_found' });
    }
    return reply.code(404).type('text/plain; charset=utf-8').send('Not found');
  });

  return { app, db };
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  const { app, db } = buildApp(cfg);
  await cleanupStaleMediaTemps(cfg);
  const cleanupTimer = setInterval(() => {
    try {
      db.cleanup();
      void cleanupStaleMediaTemps(cfg);
    } catch (err) {
      console.error('[reelgate] Cleanup failed:', (err as Error).message);
    }
  }, 10 * 60 * 1000);
  cleanupTimer.unref();

  await app.listen({ port: cfg.port, host: cfg.host });
  console.log(`ReelGate listening on http://${cfg.host}:${cfg.port} (${cfg.publicOrigin})`);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`ReelGate received ${signal}, shutting down`);
    clearInterval(cleanupTimer);
    await app.close().catch(() => {});
    db.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('[reelgate] Fatal startup error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
