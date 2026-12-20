const URL_PATTERN = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;
const TAG_PATTERN = /<[^>]*>/g;
const CONTROL_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/**
 * Converts third-party text into safe, plain, unlinked display text.
 * No HTML is preserved and URLs are removed entirely.
 */
export function sanitizePlainText(input: unknown, maxLength = 4000): string {
  if (typeof input !== 'string') return '';
  let text = input.replace(/\r\n?/g, '\n');
  text = text.replace(TAG_PATTERN, ' ');
  text = text.replace(URL_PATTERN, ' ');
  text = text.replace(CONTROL_PATTERN, '');
  text = text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n');
  text = text.replace(/\n{3,}/g, '\n\n').trim();
  if (text.length > maxLength) {
    text = `${text.slice(0, maxLength).trimEnd()}…`;
  }
  return text;
}

export function sanitizeSingleLine(input: unknown, maxLength = 240): string {
  return sanitizePlainText(input, maxLength).replace(/\s+/g, ' ').trim();
}
