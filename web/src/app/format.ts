const integer = new Intl.NumberFormat('en-GB');
const compact = new Intl.NumberFormat('en-GB', { notation: 'compact', maximumFractionDigits: 1 });
const longDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const year = new Intl.DateTimeFormat('en-GB', { year: 'numeric', timeZone: 'UTC' });

export const formatInt = (n: number): string => integer.format(n);

/** Exact below 10,000, rounded above: 9,412 then 12.4K. */
export const formatCount = (n: number): string => (n < 10_000 ? integer.format(n) : compact.format(n));

export const formatDate = (unixSeconds: number): string => longDate.format(unixSeconds * 1000);

export const formatYear = (unixSeconds: number): string => year.format(unixSeconds * 1000);

export function formatYearRange(from: number, to: number): string {
  const [a, b] = [formatYear(from), formatYear(to)];
  return a === b ? a : `${a}–${b}`;
}

export const plural = (n: number, one: string, many = `${one}s`): string => `${formatInt(n)} ${n === 1 ? one : many}`;

/** A rough probability in words, because its decimals mean nothing. */
export function formatChance(probability: number): string {
  if (probability < 0.05) return 'less than 1 in 20';
  if (probability >= 0.95) return 'more than 9 in 10';
  return `about ${Math.max(1, Math.round(probability * 10))} in 10`;
}

export function formatWait(seconds: number): string {
  if (seconds < 60) return plural(Math.max(1, Math.ceil(seconds)), 'second');
  if (seconds < 5400) return plural(Math.ceil(seconds / 60), 'minute');
  return plural(Math.ceil(seconds / 3600), 'hour');
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

export const shortSha = (sha: string): string => sha.slice(0, 7);
