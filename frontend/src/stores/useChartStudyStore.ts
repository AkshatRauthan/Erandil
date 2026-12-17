import type { UTCTimestamp } from 'lightweight-charts';
import { create } from 'zustand';
import type {
  ChartDrawing,
  CustomIndicatorConfig,
} from '../types/chartStudy';

const DRAWINGS_STORAGE_KEY = 'erandil:chart_studies_v1';
const CUSTOM_IND_STORAGE_KEY = 'erandil:chart_custom_indicators_v1';

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function saveJson<T>(key: string, val: T) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {
    // ignore storage quota errors
  }
}

interface ChartStudyState {
  drawingsByInstrument: Record<string, ChartDrawing[]>;
  customIndicators: CustomIndicatorConfig[];
  studiesLocked: boolean;
  studiesHidden: boolean;
  toggleStudiesLocked: () => void;
  toggleStudiesHidden: () => void;
  addDrawing: (instrumentKey: string, drawing: ChartDrawing) => void;
  updateDrawing: (
    instrumentKey: string,
    id: string,
    patch: Partial<ChartDrawing>
  ) => void;
  deleteDrawing: (instrumentKey: string, id: string) => void;
  undoDrawing: (instrumentKey: string) => void;
  clearDrawings: (instrumentKey: string) => void;
  pushSystemLevels: (
    instrumentKey: string,
    levels: { price: number; color: string; label: string }[]
  ) => void;
  addCustomIndicator: (ind: Omit<CustomIndicatorConfig, 'id' | 'visible'>) => void;
  toggleCustomIndicator: (id: string) => void;
  removeCustomIndicator: (id: string) => void;
}

export const useChartStudyStore = create<ChartStudyState>((set) => ({
  drawingsByInstrument: loadJson<Record<string, ChartDrawing[]>>(
    DRAWINGS_STORAGE_KEY,
    {}
  ),
  customIndicators: loadJson<CustomIndicatorConfig[]>(
    CUSTOM_IND_STORAGE_KEY,
    []
  ),
  studiesLocked: false,
  studiesHidden: false,

  toggleStudiesLocked: () => set((s) => ({ studiesLocked: !s.studiesLocked })),
  toggleStudiesHidden: () => set((s) => ({ studiesHidden: !s.studiesHidden })),

  addDrawing: (instrumentKey, drawing) =>
    set((s) => {
      const next = {
        ...s.drawingsByInstrument,
        [instrumentKey]: [...(s.drawingsByInstrument[instrumentKey] ?? []), drawing],
      };
      saveJson(DRAWINGS_STORAGE_KEY, next);
      return { drawingsByInstrument: next };
    }),

  updateDrawing: (instrumentKey, id, patch) =>
    set((s) => {
      const list = s.drawingsByInstrument[instrumentKey] ?? [];
      const next = {
        ...s.drawingsByInstrument,
        [instrumentKey]: list.map((d) => (d.id === id ? { ...d, ...patch } : d)),
      };
      saveJson(DRAWINGS_STORAGE_KEY, next);
      return { drawingsByInstrument: next };
    }),

  deleteDrawing: (instrumentKey, id) =>
    set((s) => {
      const list = s.drawingsByInstrument[instrumentKey] ?? [];
      const next = {
        ...s.drawingsByInstrument,
        [instrumentKey]: list.filter((d) => d.id !== id),
      };
      saveJson(DRAWINGS_STORAGE_KEY, next);
      return { drawingsByInstrument: next };
    }),

  undoDrawing: (instrumentKey) =>
    set((s) => {
      const list = s.drawingsByInstrument[instrumentKey] ?? [];
      if (list.length === 0) return s;
      const next = {
        ...s.drawingsByInstrument,
        [instrumentKey]: list.slice(0, -1),
      };
      saveJson(DRAWINGS_STORAGE_KEY, next);
      return { drawingsByInstrument: next };
    }),

  clearDrawings: (instrumentKey) =>
    set((s) => {
      const next = { ...s.drawingsByInstrument };
      delete next[instrumentKey];
      saveJson(DRAWINGS_STORAGE_KEY, next);
      return { drawingsByInstrument: next };
    }),

  pushSystemLevels: (instrumentKey, levels) =>
    set((s) => {
      const nowSec = Math.floor(Date.now() / 1000) as UTCTimestamp;
      const nowMs = Date.now();
      const existing = (s.drawingsByInstrument[instrumentKey] ?? []).filter(
        (d) => !d.id.startsWith('sys_')
      );
      const added: ChartDrawing[] = levels
        .filter((l) => Number.isFinite(l.price) && l.price > 0)
        .map((l, idx) => ({
          id: `sys_${nowMs}_${idx}`,
          tool: 'hline',
          points: [{ time: nowSec, price: l.price }],
          color: l.color,
          label: l.label,
          createdAt: nowMs,
        }));
      const next = {
        ...s.drawingsByInstrument,
        [instrumentKey]: [...existing, ...added],
      };
      saveJson(DRAWINGS_STORAGE_KEY, next);
      return { drawingsByInstrument: next };
    }),

  addCustomIndicator: (ind) =>
    set((s) => {
      const created: CustomIndicatorConfig = {
        ...ind,
        id: `cind_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        visible: true,
      };
      const next = [...s.customIndicators, created];
      saveJson(CUSTOM_IND_STORAGE_KEY, next);
      return { customIndicators: next };
    }),

  toggleCustomIndicator: (id) =>
    set((s) => {
      const next = s.customIndicators.map((c) =>
        c.id === id ? { ...c, visible: !c.visible } : c
      );
      saveJson(CUSTOM_IND_STORAGE_KEY, next);
      return { customIndicators: next };
    }),

  removeCustomIndicator: (id) =>
    set((s) => {
      const next = s.customIndicators.filter((c) => c.id !== id);
      saveJson(CUSTOM_IND_STORAGE_KEY, next);
      return { customIndicators: next };
    }),
}));
