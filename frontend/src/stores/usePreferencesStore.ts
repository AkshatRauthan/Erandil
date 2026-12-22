import { create } from 'zustand';
import { api } from '../api/client';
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
        };
      }
    }
  } catch {
    // ignore storage errors
  }
  return {
    timezone_mode: 'AUTO_BY_SEGMENT',
    timezone_override: 'Asia/Kolkata',
  };
}

interface PreferencesState extends TimezonePreference {
  loaded: boolean;
  saving: boolean;
  hydrate: (isAuthenticated: boolean) => Promise<void>;
  setTimezone: (
    mode: TimezoneMode,
    override: string,
    isAuthenticated: boolean
  ) => Promise<void>;
}

export const usePreferencesStore = create<PreferencesState>((set) => ({
  ...loadInitial(),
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
        loaded: true,
      });
    } catch {
      set({ loaded: true });
    }
  },

  setTimezone: async (mode, override, isAuthenticated) => {
    const next: TimezonePreference = {
      timezone_mode: mode,
      timezone_override: override,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    set({ ...next, saving: isAuthenticated });
    if (!isAuthenticated) return;
    try {
      const saved = await api.updatePreferences(next);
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
}));
