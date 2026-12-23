import { create } from 'zustand';
import { api } from '../api/client';
import type { BaselineCurrency, FxHedgeMode, FxUsdtMode } from '../types/fx';
import type { TimezoneMode, TimezonePreference } from '../utils/timezone';

const STORAGE_KEY = 'erandil_tz_pref';

function loadInitial(): TimezonePreference {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<TimezonePreference>;
      if (parsed.timezone_mode === 'MANUAL_OVERRIDE' || parsed.timezone_mode === 'AUTO_BY_SEGMENT') {
        return {
          timezone_mode: parsed.timezone_mode,
          timezone_override: parsed.timezone_override || 'Asia/Kolkata',
          reporting_currency: parsed.reporting_currency || 'INR',
          fx_usdt_mode: parsed.fx_usdt_mode || 'LIVE_PEG',
          fx_hedge_mode: parsed.fx_hedge_mode || 'UNHEDGED',
        };
      }
    }
  } catch {
    // ignore storage errors
  }
  return {
    timezone_mode: 'AUTO_BY_SEGMENT',
    timezone_override: 'Asia/Kolkata',
    reporting_currency: 'INR',
    fx_usdt_mode: 'LIVE_PEG',
    fx_hedge_mode: 'UNHEDGED',
  };
}

interface PreferencesState extends TimezonePreference {
  reporting_currency: BaselineCurrency;
  fx_usdt_mode: FxUsdtMode;
  fx_hedge_mode: FxHedgeMode;
  tax_jurisdiction: 'IN' | 'US' | 'NONE';
  tax_slab_pct: number;
  loaded: boolean;
  saving: boolean;
  hydrate: (isAuthenticated: boolean) => Promise<void>;
  setTimezone: (
    mode: TimezoneMode,
    override: string,
    isAuthenticated: boolean
  ) => Promise<void>;
  setFxPreference: (
    patch: {
      reporting_currency?: BaselineCurrency;
      fx_usdt_mode?: FxUsdtMode;
      fx_hedge_mode?: FxHedgeMode;
      tax_jurisdiction?: 'IN' | 'US' | 'NONE';
      tax_slab_pct?: number;
    },
    isAuthenticated: boolean
  ) => Promise<void>;
}

export const usePreferencesStore = create<PreferencesState>((set, get) => ({
  ...loadInitial(),
  reporting_currency: loadInitial().reporting_currency ?? 'INR',
  fx_usdt_mode: loadInitial().fx_usdt_mode ?? 'LIVE_PEG',
  fx_hedge_mode: loadInitial().fx_hedge_mode ?? 'UNHEDGED',
  tax_jurisdiction: loadInitial().tax_jurisdiction ?? 'IN',
  tax_slab_pct: loadInitial().tax_slab_pct ?? 30,
  loaded: false,
  saving: false,

  hydrate: async (isAuthenticated) => {
    if (!isAuthenticated) {
      set({ loaded: true });
      return;
    }
    try {
      const pref = await api.getPreferences();
      localStorage.setItem(STORAGE_KEY, JSON.stringify(pref));
      set({
        timezone_mode: pref.timezone_mode,
        timezone_override: pref.timezone_override,
        reporting_currency: pref.reporting_currency ?? 'INR',
        fx_usdt_mode: pref.fx_usdt_mode ?? 'LIVE_PEG',
        fx_hedge_mode: pref.fx_hedge_mode ?? 'UNHEDGED',
        tax_jurisdiction: pref.tax_jurisdiction ?? 'IN',
        tax_slab_pct: pref.tax_slab_pct ?? 30,
        loaded: true,
      });
    } catch {
      set({ loaded: true });
    }
  },

  setTimezone: async (mode, override, isAuthenticated) => {
    const cur = get();
    const next: TimezonePreference = {
      timezone_mode: mode,
      timezone_override: override,
      reporting_currency: cur.reporting_currency,
      fx_usdt_mode: cur.fx_usdt_mode,
      fx_hedge_mode: cur.fx_hedge_mode,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    set({ timezone_mode: mode, timezone_override: override, saving: isAuthenticated });
    if (!isAuthenticated) return;
    try {
      const saved = await api.updatePreferences({ timezone_mode: mode, timezone_override: override });
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
      set({
        timezone_mode: saved.timezone_mode,
        timezone_override: saved.timezone_override,
        saving: false,
      });
    } catch (err) {
      set({ saving: false });
      throw err;
    }
  },

  setFxPreference: async (patch, isAuthenticated) => {
    const cur = get();
    const next = {
      timezone_mode: cur.timezone_mode,
      timezone_override: cur.timezone_override,
      reporting_currency: patch.reporting_currency ?? cur.reporting_currency,
      fx_usdt_mode: patch.fx_usdt_mode ?? cur.fx_usdt_mode,
      fx_hedge_mode: patch.fx_hedge_mode ?? cur.fx_hedge_mode,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    set({ ...patch, saving: isAuthenticated });
    if (!isAuthenticated) return;
    try {
      const saved = await api.updatePreferences(patch);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
      set({
        reporting_currency: saved.reporting_currency ?? next.reporting_currency,
        fx_usdt_mode: saved.fx_usdt_mode ?? next.fx_usdt_mode,
        fx_hedge_mode: saved.fx_hedge_mode ?? next.fx_hedge_mode,
        saving: false,
      });
    } catch (err) {
      set({ saving: false });
      throw err;
    }
  },
}));
