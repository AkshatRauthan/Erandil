import type { CandlestickData, LineData, UTCTimestamp } from 'lightweight-charts';

export interface OhlcvBar {
  time: UTCTimestamp;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export function toHeikinAshi(bars: OhlcvBar[]): CandlestickData[] {
  const result: CandlestickData[] = [];
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const haClose = (b.open + b.high + b.low + b.close) / 4;
    const prev = result[i - 1];
    const haOpen = prev ? (prev.open + prev.close) / 2 : (b.open + b.close) / 2;
    const haHigh = Math.max(b.high, haOpen, haClose);
    const haLow = Math.min(b.low, haOpen, haClose);
    result.push({
      time: b.time,
      open: haOpen,
      high: haHigh,
      low: haLow,
      close: haClose,
    });
  }
  return result;
}

export function computeSma(bars: OhlcvBar[], period: number): LineData[] {
  const out: LineData[] = [];
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    sum += bars[i].close;
    if (i >= period) sum -= bars[i - period].close;
    if (i >= period - 1) {
      out.push({ time: bars[i].time, value: sum / period });
    }
  }
  return out;
}

export function computeEma(bars: OhlcvBar[], period: number): LineData[] {
  if (bars.length < period) return [];
  const k = 2 / (period + 1);
  let ema = bars.slice(0, period).reduce((acc, b) => acc + b.close, 0) / period;
  const out: LineData[] = [{ time: bars[period - 1].time, value: ema }];
  for (let i = period; i < bars.length; i++) {
    ema = bars[i].close * k + ema * (1 - k);
    out.push({ time: bars[i].time, value: ema });
  }
  return out;
}

export function computeBollinger(
  bars: OhlcvBar[],
  period = 20,
  mult = 2
): { upper: LineData[]; middle: LineData[]; lower: LineData[] } {
  const upper: LineData[] = [];
  const middle: LineData[] = [];
  const lower: LineData[] = [];
  for (let i = period - 1; i < bars.length; i++) {
    const slice = bars.slice(i - period + 1, i + 1);
    const mean = slice.reduce((a, b) => a + b.close, 0) / period;
    const variance =
      slice.reduce((a, b) => a + (b.close - mean) * (b.close - mean), 0) / period;
    const std = Math.sqrt(variance);
    const time = bars[i].time;
    middle.push({ time, value: mean });
    upper.push({ time, value: mean + mult * std });
    lower.push({ time, value: mean - mult * std });
  }
  return { upper, middle, lower };
}

export function computeVwap(bars: OhlcvBar[]): LineData[] {
  const out: LineData[] = [];
  let cumPv = 0;
  let cumVol = 0;
  for (const b of bars) {
    const typical = (b.high + b.low + b.close) / 3;
    const vol = b.volume > 0 ? b.volume : 1;
    cumPv += typical * vol;
    cumVol += vol;
    out.push({ time: b.time, value: cumPv / cumVol });
  }
  return out;
}

export function computeSuperTrend(
  bars: OhlcvBar[],
  period = 10,
  multiplier = 3
): LineData[] {
  if (bars.length < period + 1) return [];
  const tr: number[] = [];
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (i === 0) {
      tr.push(b.high - b.low);
    } else {
      const prevClose = bars[i - 1].close;
      tr.push(
        Math.max(
          b.high - b.low,
          Math.abs(b.high - prevClose),
          Math.abs(b.low - prevClose)
        )
      );
    }
  }

  // Wilder's / simple ATR seed
  let atr = tr.slice(0, period).reduce((a, v) => a + v, 0) / period;
  const out: LineData[] = [];
  let finalUpper = 0;
  let finalLower = 0;
  let trendUp = true;

  for (let i = period - 1; i < bars.length; i++) {
    if (i > period - 1) {
      atr = (atr * (period - 1) + tr[i]) / period;
    }
    const b = bars[i];
    const hl2 = (b.high + b.low) / 2;
    const basicUpper = hl2 + multiplier * atr;
    const basicLower = hl2 - multiplier * atr;

    if (i === period - 1) {
      finalUpper = basicUpper;
      finalLower = basicLower;
      trendUp = b.close >= hl2;
    } else {
      const prevClose = bars[i - 1].close;
      finalUpper = basicUpper < finalUpper || prevClose > finalUpper ? basicUpper : finalUpper;
      finalLower = basicLower > finalLower || prevClose < finalLower ? basicLower : finalLower;
      if (trendUp && b.close < finalLower) {
        trendUp = false;
      } else if (!trendUp && b.close > finalUpper) {
        trendUp = true;
      }
    }

    out.push({
      time: b.time,
      value: trendUp ? finalLower : finalUpper,
    });
  }
  return out;
}
