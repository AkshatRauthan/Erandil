import type { UsdtPegInfo } from '../../types/fx';

export function UsdtPegMonitorStrip({
  peg,
  cryptoNativeEquity,
}: {
  peg: UsdtPegInfo;
  cryptoNativeEquity: number;
}) {
  const absBps = Math.abs(peg.basis_bps);
  const basisColor =
    absBps <= 10 ? '#089981' : absBps <= 30 ? '#F59E0B' : '#F23645';
  const span = Math.max(0.0001, peg.max_30d - peg.min_30d);
  const markerPct = Math.max(
    0,
    Math.min(100, ((peg.usdt_to_usd - peg.min_30d) / span) * 100)
  );
  const pegImpactUsd = cryptoNativeEquity * (peg.usdt_to_usd - 1.0);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#1E2433] bg-[#12161F] px-4 py-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-4">
        <div>
          <div className="text-[10px] font-semibold uppercase tracking-wide text-[#848E9C]">
            Live USDT / USD Peg
          </div>
          <div className="mono flex items-center gap-2 font-bold tabular-nums text-[#EAECEF]">
            <span className="text-sm">{peg.usdt_to_usd.toFixed(4)} USD</span>
            <span
              className="rounded px-1.5 py-0.5 text-[10px] font-bold"
              style={{ backgroundColor: `${basisColor}22`, color: basisColor }}
            >
              {peg.basis_bps >= 0 ? '+' : ''}
              {peg.basis_bps.toFixed(1)} bps
            </span>
          </div>
        </div>

        <div className="hidden h-7 w-px bg-[#1E2433] sm:block" />

        <div className="min-w-[180px]">
          <div className="mono flex justify-between text-[10px] text-[#848E9C] tabular-nums">
            <span>30D Min {peg.min_30d.toFixed(4)}</span>
            <span>Max {peg.max_30d.toFixed(4)}</span>
          </div>
          <div className="relative mt-1 h-1.5 w-full rounded bg-[#0B0E14]">
            <div
              className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#0B0E14]"
              style={{ left: `${markerPct}%`, backgroundColor: basisColor }}
            />
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-[11px]">
        <span className="mono rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-0.5 font-semibold text-[#22D3EE]">
          {peg.mode}
        </span>
        <span className="mono text-[#848E9C] tabular-nums">
          Peg Impact on Crypto:{' '}
          <strong className={pegImpactUsd >= 0 ? 'text-[#089981]' : 'text-[#F23645]'}>
            {pegImpactUsd >= 0 ? '+' : '-'}${Math.abs(pegImpactUsd).toFixed(0)}
          </strong>
        </span>
      </div>
    </div>
  );
}
