import { create } from 'zustand';
import { playAlertChime, type AlertTone } from '../hooks/useAlertAudio';
import type { PriceAlertRow } from '../types/workspaces';

export interface AlertToastItem {
  id: string;
  symbolId?: number;
  instrumentKey: string;
  title: string;
  detail: string;
  tone: 'alert' | 'challenge' | 'bull';
  createdAt: number;
}

interface AlertStoreState {
  alerts: PriceAlertRow[];
  unreadCount: number;
  muted: boolean;
  toasts: AlertToastItem[];
  setAlerts: (alerts: PriceAlertRow[]) => void;
  setMuted: (muted: boolean) => void;
  clearUnread: () => void;
  pushAlertToast: (
    item: Omit<AlertToastItem, 'id' | 'createdAt'>,
    soundTone?: AlertTone
  ) => void;
  dismissAlertToast: (id: string) => void;
}

export const useAlertStore = create<AlertStoreState>((set, get) => ({
  alerts: [],
  unreadCount: 0,
  muted: false,
  toasts: [],

  setAlerts: (alerts) => set({ alerts }),
  setMuted: (muted) => set({ muted }),
  clearUnread: () => set({ unreadCount: 0 }),

  pushAlertToast: (item, soundTone = 'SONAR') => {
    const id = `alrt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    if (!get().muted) {
      playAlertChime(soundTone);
    }
    set((s) => ({
      unreadCount: s.unreadCount + 1,
      toasts: [...s.toasts.slice(-3), { ...item, id, createdAt: Date.now() }],
    }));
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, 6500);
  },

  dismissAlertToast: (id) =>
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));
