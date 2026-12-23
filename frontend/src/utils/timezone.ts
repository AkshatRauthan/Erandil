export type TimezoneMode = 'AUTO_BY_SEGMENT' | 'MANUAL_OVERRIDE';

export interface TimezonePreference {
  timezone_mode: TimezoneMode;
  timezone_override: string;
  reporting_currency?: import('../types/fx').BaselineCurrency;
  fx_usdt_mode?: import('../types/fx').FxUsdtMode;
  fx_hedge_mode?: import('../types/fx').FxHedgeMode;
  tax_jurisdiction?: 'IN' | 'US' | 'NONE';
  tax_slab_pct?: number;
}

export const COMMON_TIMEZONES: Array<{ value: string; label: string }> = [
  { value: 'Asia/Kolkata', label: 'India Standard Time (Asia/Kolkata · IST)' },
  { value: 'America/New_York', label: 'US Eastern (America/New_York · EST/EDT)' },
  { value: 'America/Chicago', label: 'US Central (America/Chicago · CST/CDT)' },
  { value: 'America/Los_Angeles', label: 'US Pacific (America/Los_Angeles · PST/PDT)' },
  { value: 'UTC', label: 'Coordinated Universal Time (UTC)' },
  { value: 'Europe/London', label: 'London (Europe/London · GMT/BST)' },
  { value: 'Europe/Berlin', label: 'Central Europe (Europe/Berlin · CET/CEST)' },
  { value: 'Asia/Dubai', label: 'Dubai (Asia/Dubai · GST)' },
  { value: 'Asia/Singapore', label: 'Singapore (Asia/Singapore · SGT)' },
  { value: 'Asia/Tokyo', label: 'Tokyo (Asia/Tokyo · JST)' },
];

export function resolveEffectiveTimezone(
  segment: 'EQUITY' | 'FNO' | 'CRYPTO',
  equityRegion: 'IN' | 'US',
  pref: TimezonePreference
): string {
  if (pref.timezone_mode === 'MANUAL_OVERRIDE' && pref.timezone_override) {
    return pref.timezone_override;
  }
  if (segment === 'CRYPTO') return 'UTC';
  if (segment === 'FNO') return 'Asia/Kolkata';
  return equityRegion === 'US' ? 'America/New_York' : 'Asia/Kolkata';
}

export function formatTzAbbr(tz: string, date: Date = new Date()): string {
  if (tz === 'Asia/Kolkata') return 'IST';
  if (tz === 'UTC') return 'UTC';
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      timeZoneName: 'short',
    }).formatToParts(date);
    const name = parts.find((p) => p.type === 'timeZoneName')?.value;
    return name || tz;
  } catch {
    return tz;
  }
}

export function formatDateInTz(isoOrDate: string | Date, tz: string): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(d);
    const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
    const m = parts.find((p) => p.type === 'month')?.value ?? '01';
    const day = parts.find((p) => p.type === 'day')?.value ?? '01';
    return `${y}-${m}-${day}`;
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

export function formatTimeInTz(isoOrDate: string | Date, tz: string): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(d);
  } catch {
    return d.toISOString().slice(11, 19);
  }
}

export function formatMonthInTz(date: Date, tz: string): string {
  return formatDateInTz(date, tz).slice(0, 7);
}

export function shiftDateStr(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function shiftMonthStr(monthStr: string, deltaMonths: number): string {
  const [y, m] = monthStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1 + deltaMonths, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}
