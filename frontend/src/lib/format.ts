const eurFormatter = new Intl.NumberFormat('en-IE', {
  style: 'currency',
  currency: 'EUR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const intFormatter = new Intl.NumberFormat('en-IE', {
  maximumFractionDigits: 0,
});

const shortDateFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

export function formatEur(raw: string | number): string {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) {
    return eurFormatter.format(0);
  }
  return eurFormatter.format(num);
}

export function formatQuantity(raw: string | number, allowFractional = true): string {
  const str = typeof raw === 'number' ? raw.toString() : raw.trim();
  const num = Number(str);
  if (!Number.isFinite(num)) {
    return '0';
  }
  if (!allowFractional || Number.isInteger(num)) {
    return intFormatter.format(Math.trunc(num));
  }

  // trim trailing decimal zeroes while preserving grouping on the integer part
  const sign = num < 0 ? '-' : '';
  const absFixed = Math.abs(num).toFixed(4).replace(/\.?0+$/, '');
  const [intPart, fracPart] = absFixed.split('.');
  const formattedInt = intFormatter.format(Number(intPart));
  return fracPart ? `${sign}${formattedInt}.${fracPart}` : `${sign}${formattedInt}`;
}

export function formatSignedDelta(raw: string | number, allowFractional = true): string {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || num === 0) {
    return '0';
  }
  const formatted = formatQuantity(Math.abs(num), allowFractional);
  return num > 0 ? `+${formatted}` : `-${formatted}`;
}

export function formatRelativeTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const diffSec = Math.floor((now.getTime() - date.getTime()) / 1000);
  if (diffSec < 60) {
    return 'Just now';
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin} min ago`;
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return `${diffHr} hr ago`;
  }
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays <= 7) {
    return diffDays === 1 ? '1 day ago' : `${diffDays} days ago`;
  }
  return shortDateFormatter.format(date);
}

export function formatAbsoluteTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm} UTC`;
}
