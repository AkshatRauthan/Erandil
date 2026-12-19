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

export function formatPrice(val: string | number | null | undefined, decimals?: number): string {
  if (val === null || val === undefined || val === '') return '—';
  const num = typeof val === 'string' ? Number(val) : val;
  if (!Number.isFinite(num)) return '—';
  const abs = Math.abs(num);
  const d =
    decimals !== undefined
      ? decimals
      : abs > 0 && abs < 0.01
        ? 6
        : abs > 0 && abs < 1
          ? 4
          : 2;
  return num.toLocaleString('en-US', {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });
}

export function formatPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const clean = Math.abs(val) < 0.005 ? 0 : val;
  const sign = clean > 0 ? '+' : '';
  return `${sign}${clean.toFixed(2)}%`;
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return `${h}h ${m}m`;
}
