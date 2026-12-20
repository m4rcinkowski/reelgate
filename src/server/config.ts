import path from 'node:path';

export interface AppConfig {
  port: number;
  host: string;
  publicOrigin: string;
  rpId: string;
  rpName: string;
  dataDir: string;
  dbPath: string;
  staticDir: string;
  mediaDir: string;
  ytDlpPath: string;
  denoPath: string;
  mediaHostAllowlist: string[];
  instagramMaxBytes: number;
  mediaQuotaBytes: number;
  instagramDownloadTimeoutMs: number;
  linkEncryptionKey: string;
  setupCode: string;
  cookieSecure: boolean;
  isProduction: boolean;
}

function positiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

export function loadConfig(): AppConfig {
  const port = Number.parseInt(process.env.PORT ?? '3000', 10);
  if (!Number.isFinite(port) || port <= 0 || port > 65535) {
    throw new Error('PORT must be a valid TCP port');
  }

  const host = process.env.HOST ?? '127.0.0.1';
  const publicOrigin = (process.env.PUBLIC_ORIGIN ?? 'http://localhost:3000').replace(/\/+$/, '');
  const parsedOrigin = new URL(publicOrigin);
  if (parsedOrigin.protocol !== 'https:' && parsedOrigin.protocol !== 'http:') {
    throw new Error('PUBLIC_ORIGIN must be an http(s) origin');
  }

  const rpId = process.env.RP_ID ?? parsedOrigin.hostname;
  const rpName = process.env.RP_NAME ?? 'ReelGate';
  const dataDir = path.resolve(process.env.DATA_DIR ?? '.data');
  const staticDir = path.resolve(process.env.STATIC_DIR ?? 'dist/public');
  const mediaDir = path.resolve(process.env.MEDIA_DIR ?? path.join(dataDir, 'media'));
  const ytDlpPath = process.env.YTDLP_PATH?.trim() || 'yt-dlp';
  const denoPath = process.env.DENO_PATH?.trim() || '';
  const mediaHostAllowlist = (process.env.MEDIA_HOST_ALLOWLIST ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);

  const instagramMaxBytes = positiveIntEnv('INSTAGRAM_MAX_MB', 200) * 1024 * 1024;
  const mediaQuotaBytes = positiveIntEnv('MEDIA_QUOTA_MB', 2048) * 1024 * 1024;
  const instagramDownloadTimeoutMs = positiveIntEnv('INSTAGRAM_DOWNLOAD_TIMEOUT_MS', 75_000);

  const linkEncryptionKey = (process.env.LINK_ENCRYPTION_KEY ?? '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(linkEncryptionKey)) {
    throw new Error('LINK_ENCRYPTION_KEY must be exactly 64 hex characters');
  }

  const setupCode = (process.env.SETUP_CODE ?? '').trim();
  if (setupCode.length < 6) {
    throw new Error('SETUP_CODE must be at least 6 characters long');
  }

  const cookieSecure = parsedOrigin.protocol === 'https:';

  return {
    port,
    host,
    publicOrigin,
    rpId,
    rpName,
    dataDir,
    dbPath: path.join(dataDir, 'reelgate.db'),
    staticDir,
    mediaDir,
    ytDlpPath,
    denoPath,
    mediaHostAllowlist,
    instagramMaxBytes,
    mediaQuotaBytes,
    instagramDownloadTimeoutMs,
    linkEncryptionKey,
    setupCode,
    cookieSecure,
    isProduction: process.env.NODE_ENV === 'production',
  };
}
