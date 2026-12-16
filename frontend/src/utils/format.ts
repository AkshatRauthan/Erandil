export function currencySymbol(currency?: string): string {
  if (currency === 'INR') return '₹';
  if (currency === 'USDT') return '₮';
  return '$';
}

export function formatMoney(val: string | number | null | undefined, currency = 'INR', decimals = 2): string {
  if (val === null || val === undefined || val === '') return '—';
  const num = typeof val === 'string' ? Number(val) : val;
  if (!Number.isFinite(num)) return '—';
  const sym = currencySymbol(currency);
  const abs = Math.abs(num);
  const formatted = abs.toLocaleString(currency === 'INR' ? 'en-IN' : 'en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return num < 0 ? `-${sym}${formatted}` : `${sym}${formatted}`;
}

export function formatPrice(val: string | number | null | undefined, decimals = 2): string {
  if (val === null || val === undefined || val === '') return '—';
  const num = typeof val === 'string' ? Number(val) : val;
  if (!Number.isFinite(num)) return '—';
  return num.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(2)}%`;
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return `${h}h ${m}m`;
}
