import http from 'node:http';
import https from 'node:https';
import type { AppConfig } from './config';

const GOOGLEVIDEO_HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.googlevideo\.com$/i;
const MEDIA_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';
const MAX_REDIRECTS = 3;

export interface UpstreamStreamHandle {
  req: http.ClientRequest;
  res: http.IncomingMessage;
  url: string;
}

export class UpstreamHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'UpstreamHttpError';
    this.status = status;
  }
}

function matchesAllowlist(url: URL, allowlist: string[]): boolean {
  if (allowlist.length === 0) return false;
  const host = url.hostname.toLowerCase();
  const hostPort = url.port ? `${host}:${url.port}` : host;
  return allowlist.some((entry) => entry === host || entry === hostPort);
}

export function isAllowedMediaUrl(rawUrl: string, cfg: AppConfig): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (matchesAllowlist(url, cfg.mediaHostAllowlist)) {
    return url.protocol === 'https:' || url.protocol === 'http:';
  }
  if (url.protocol !== 'https:') return false;
  if (url.port && url.port !== '443') return false;
  return GOOGLEVIDEO_HOST.test(url.hostname);
}

function transportFor(url: URL): typeof http | typeof https {
  return url.protocol === 'https:' ? https : http;
}

export function openUpstreamStream(
  cfg: AppConfig,
  rawUrl: string,
  options: { method?: 'GET' | 'HEAD'; range?: string },
  timeoutMs = 20_000,
): Promise<UpstreamStreamHandle> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let currentUrl = rawUrl;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };

    const timer = setTimeout(() => {
      fail(new Error('Media upstream request timed out'));
    }, timeoutMs);

    const attempt = (urlString: string, redirectsLeft: number): void => {
      if (!isAllowedMediaUrl(urlString, cfg)) {
        fail(new Error('Media upstream URL is not allowed'));
        return;
      }
      const url = new URL(urlString);
      const headers: Record<string, string> = {
        accept: '*/*',
        'accept-encoding': 'identity',
        'user-agent': MEDIA_USER_AGENT,
      };
      if (options.range) headers.range = options.range;

      const req = transportFor(url).request(
        url,
        {
          method: options.method ?? 'GET',
          headers,
        },
        (res) => {
          const status = res.statusCode ?? 502;
          const location = typeof res.headers.location === 'string' ? res.headers.location : null;
          if (status >= 300 && status < 400 && location && redirectsLeft > 0) {
            res.resume();
            let next: string;
            try {
              next = new URL(location, url).toString();
            } catch {
              fail(new Error('Media upstream returned an invalid redirect'));
              return;
            }
            if (!isAllowedMediaUrl(next, cfg)) {
              fail(new Error('Media upstream redirected to a disallowed host'));
              return;
            }
            attempt(next, redirectsLeft - 1);
            return;
          }
          if (settled) {
            res.resume();
            return;
          }
          settled = true;
          clearTimeout(timer);
          currentUrl = urlString;
          resolve({ req, res, url: currentUrl });
        },
      );

      req.on('error', (err) => {
        if (!settled) fail(err);
      });
      req.end();
    };

    attempt(currentUrl, MAX_REDIRECTS);
  });
}

export async function fetchUpstreamRange(
  cfg: AppConfig,
  url: string,
  range: string,
  maxBytes: number,
  timeoutMs = 15_000,
): Promise<Buffer> {
  const handle = await openUpstreamStream(cfg, url, { method: 'GET', range }, timeoutMs);
  const { req, res } = handle;
  const status = res.statusCode ?? 502;
  if (status !== 200 && status !== 206) {
    res.resume();
    req.destroy();
    throw new UpstreamHttpError(status, `Media upstream range request returned HTTP ${status}`);
  }
  return await new Promise<Buffer>((resolve, reject) => {
    let settled = false;
    const chunks: Buffer[] = [];
    let total = 0;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      req.destroy();
      reject(new Error('Media upstream range read timed out'));
    }, timeoutMs);

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      res.destroy();
      if (err) reject(err);
      else resolve(Buffer.concat(chunks));
    };

    res.on('data', (chunk: Buffer) => {
      if (settled) return;
      const remaining = maxBytes - total;
      if (remaining <= 0) return;
      if (chunk.length >= remaining) {
        chunks.push(chunk.subarray(0, remaining));
        total += remaining;
        finish();
        return;
      }
      chunks.push(chunk);
      total += chunk.length;
    });
    res.on('end', () => finish());
    res.on('error', (err) => finish(err));
    res.on('aborted', () => finish(new Error('Media upstream range response aborted')));
    req.on('error', (err) => finish(err));
  });
}
