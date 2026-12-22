import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import {
  STUDY_COLORS,
  type CustomIndicatorConfig,
  type CustomIndicatorType,
} from '../../types/chartStudy';

interface CustomIndicatorModalProps {
  open: boolean;
  onClose: () => void;
  onAdd: (cfg: Omit<CustomIndicatorConfig, 'id' | 'visible'>) => void;
}

export function CustomIndicatorModal({
  open,
  onClose,
  onAdd,
}: CustomIndicatorModalProps) {
  const [type, setType] = useState<CustomIndicatorType>('ema');
  const [period, setPeriod] = useState('50');
  const [multiplier, setMultiplier] = useState('3');
  const [color, setColor] = useState<string>(STUDY_COLORS[3]);

  if (!open) return null;

  const needsMultiplier = type === 'bb' || type === 'supertrend';

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const p = Math.max(2, Math.min(500, Math.round(Number(period) || 20)));
    const mult = Math.max(0.5, Math.min(10, Number(multiplier) || 2));
    onAdd({
      type,
      period: p,
      multiplier: needsMultiplier ? mult : undefined,
      color,
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-80 rounded-lg border border-[#1E2433] bg-[#12161F] p-4 shadow-2xl"
      >
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
            Add Custom Indicator
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="text-[#848E9C] hover:text-[#EAECEF]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 text-xs">
          <div>
            <label className="mb-1 block text-[11px] text-[#848E9C]">
              Study Type
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  ['ema', 'EMA'],
                  ['sma', 'SMA'],
                  ['bb', 'Bollinger Bands'],
                  ['supertrend', 'SuperTrend'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setType(id);
                    if (id === 'bb') setMultiplier('2');
                    if (id === 'supertrend') setMultiplier('3');
                  }}
                  className={`rounded border px-2 py-1.5 text-left font-medium ${
                    type === id
                      ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#3B82F6]'
                      : 'border-[#1E2433] bg-[#0B0E14] text-[#848E9C] hover:text-[#EAECEF]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[11px] text-[#848E9C]">
                Period
              </label>
              <input
                type="number"
                min={2}
                max={500}
                value={period}
                onChange={(e) => setPeriod(e.target.value)}
                className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5 mono text-[#EAECEF] outline-none focus:border-[#3B82F6]"
              />
            </div>
            {needsMultiplier && (
              <div>
                <label className="mb-1 block text-[11px] text-[#848E9C]">
                  {type === 'bb' ? 'StdDev Mult' : 'ATR Mult'}
                </label>
                <input
                  type="number"
                  step="0.1"
                  min={0.5}
                  max={10}
                  value={multiplier}
                  onChange={(e) => setMultiplier(e.target.value)}
                  className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5 mono text-[#EAECEF] outline-none focus:border-[#3B82F6]"
                />
              </div>
            )}
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-[#848E9C]">
              Line Color
            </label>
            <div className="flex items-center gap-2">
              {STUDY_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  className={`h-5 w-5 rounded-full border transition-transform ${
                    color === c ? 'scale-110 border-white' : 'border-white/20'
                  }`}
                  style={{ backgroundColor: c }}
                />
              ))}
            </div>
          </div>
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-[#1E2433] px-3 py-1.5 text-xs text-[#848E9C] hover:text-[#EAECEF]"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="flex items-center gap-1 rounded bg-[#3B82F6] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#2563EB]"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Study
          </button>
        </div>
      </form>
    </div>
  );
}
