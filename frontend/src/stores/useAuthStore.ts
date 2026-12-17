import { create } from 'zustand';
import { api, getStoredTokens, setStoredTokens } from '../api/client';
import type { UserProfile } from '../types/api';

const GUEST_KEY = 'erandil.guest_mode';

interface AuthState {
  user: UserProfile | null;
  isAuthenticated: boolean;
  isGuestMode: boolean;
  mfaRequired: boolean;
  isLoading: boolean;
  error: string | null;
  bootstrap: () => Promise<void>;
  enterGuestMode: () => void;
  login: (email: string, password: string, totpCode?: string) => Promise<boolean>;
  register: (email: string, password: string, phone?: string) => Promise<boolean>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
  clearError: () => void;
  clearMfa: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  isAuthenticated: Boolean(getStoredTokens()?.access_token),
  isGuestMode: sessionStorage.getItem(GUEST_KEY) === '1',
  mfaRequired: false,
  isLoading: false,
  error: null,

  clearError: () => set({ error: null }),
  clearMfa: () => set({ mfaRequired: false, error: null }),

  enterGuestMode: () => {
    sessionStorage.setItem(GUEST_KEY, '1');
    set({ isGuestMode: true, error: null });
  },

  bootstrap: async () => {
    const tokens = getStoredTokens();
    if (!tokens?.access_token) {
      set({ user: null, isAuthenticated: false });
      return;
    }
    set({ isLoading: true });
    try {
      const user = await api.me();
      set({ user, isAuthenticated: true, isLoading: false, error: null });
    } catch {
      setStoredTokens(null);
      set({ user: null, isAuthenticated: false, isLoading: false });
    }
  },

  login: async (email, password, totpCode) => {
    set({ isLoading: true, error: null });
    try {
      const res = await api.login({
        email,
        password,
        totp_code: totpCode || undefined,
      });
      setStoredTokens({
        access_token: res.access_token,
        refresh_token: res.refresh_token,
      });
      set({ user: res.user, isAuthenticated: true, mfaRequired: false, isLoading: false, error: null });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Login failed';
      if (msg.includes('MFA_REQUIRED')) {
        set({ isLoading: false, mfaRequired: true, error: null });
        return false;
      }
      set({ isLoading: false, error: msg });
      return false;
    }
  },

  register: async (email, password, phone) => {
    set({ isLoading: true, error: null });
    try {
      await api.register({ email, password, phone: phone || undefined });
      set({ isLoading: false, error: null });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Registration failed';
      set({ isLoading: false, error: msg });
      return false;
    }
  },

  logout: async () => {
    const tokens = getStoredTokens();
    if (tokens?.refresh_token) {
      try {
        await api.logout(tokens.refresh_token);
      } catch {
        // ignore network errors during logout
      }
    }
    sessionStorage.removeItem(GUEST_KEY);
    setStoredTokens(null);
    set({ user: null, isAuthenticated: false, isGuestMode: false, error: null });
  },

  refreshUser: async () => {
    try {
      const user = await api.me();
      set({ user });
    } catch {
      // ignore
    }
  },
}));
