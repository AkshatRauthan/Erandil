import type { ProductType } from '../types/api';

export type MarketSegment = 'EQUITY' | 'FNO' | 'CRYPTO';

export const MARKET_SEGMENT_LABELS: Record<MarketSegment, string> = {
  EQUITY: 'Equity',
  FNO: 'Futures & Options',
  CRYPTO: 'Crypto',
};

export function getInstrumentSegment(instrumentKey: string): MarketSegment {
  const upper = instrumentKey.toUpperCase();
  if (upper.startsWith('BINANCE:')) return 'CRYPTO';
  if (
    upper.startsWith('NFO:') ||
    upper.endsWith('FUT') ||
    upper.endsWith('CE') ||
    upper.endsWith('PE')
  ) {
    return 'FNO';
  }
  return 'EQUITY';
}

export function getProductsForSegment(segment: MarketSegment): ProductType[] {
  switch (segment) {
    case 'EQUITY':
      return ['MIS', 'CNC'];
    case 'FNO':
      return ['NRML', 'MIS'];
    case 'CRYPTO':
      return ['SPOT', 'PERP'];
  }
}

export function getDefaultProductForSegment(segment: MarketSegment): ProductType {
  switch (segment) {
    case 'EQUITY':
      return 'MIS';
    case 'FNO':
      return 'NRML';
    case 'CRYPTO':
      return 'SPOT';
  }
}
