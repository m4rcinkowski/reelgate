import { errorMessageForCode, t } from './i18n';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export async function api<T>(
  path: string,
  options: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { accept: 'application/json' };
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body,
      credentials: 'same-origin',
      cache: 'no-store',
      signal: options.signal,
    });
  } catch {
    throw new ApiError(0, 'network', t('error.network'));
  }

  const contentType = response.headers.get('content-type') ?? '';
  let payload: unknown = null;
  if (contentType.includes('application/json')) {
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const data = (payload ?? {}) as { error?: string; code?: string };
    const code = data.code ?? 'request_failed';
    throw new ApiError(
      response.status,
      code,
      errorMessageForCode(code) ?? data.error ?? t('error.generic'),
    );
  }

  return payload as T;
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    return errorMessageForCode(err.code) ?? err.message;
  }
  if (err instanceof DOMException && (err.name === 'NotAllowedError' || err.name === 'AbortError')) {
    return t('error.passkeyCancelled');
  }
  if (err instanceof Error && err.name === 'AbortError') return t('error.cancelled');
  if (err instanceof Error && err.message) return err.message;
  return t('error.generic');
}
