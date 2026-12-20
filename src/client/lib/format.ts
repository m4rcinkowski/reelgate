import { intlLocale, locale } from './i18n';

export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds || 0));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${minutes}:${String(secs).padStart(2, '0')}`;
}

export function formatDateTime(timestamp: number | null | undefined): string {
  if (!timestamp) return '—';
  try {
    return new Intl.DateTimeFormat(intlLocale, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleString(intlLocale);
  }
}

export function formatDate(timestamp: number | null | undefined): string {
  if (!timestamp) return '—';
  try {
    return new Intl.DateTimeFormat(intlLocale, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleDateString(intlLocale);
  }
}

export function formatLifetime(seconds: number): string {
  const days = Math.max(1, Math.round(seconds / 86400));
  if (locale === 'pl') return days === 1 ? '1 dzień' : `${days} dni`;
  return days === 1 ? '1 day' : `${days} days`;
}

export function formatMediaSize(bytes: number): string {
  const megabytes = Math.max(0, bytes || 0) / (1024 * 1024);
  try {
    return `${new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 1 }).format(megabytes)} MB`;
  } catch {
    return `${megabytes.toFixed(1)} MB`;
  }
}
