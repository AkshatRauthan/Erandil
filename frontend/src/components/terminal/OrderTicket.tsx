import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import { useMarketStore, useToastStore } from '../../stores/useMarketStore';
import type { OrderType, ProductType, Side, TimeInForce } from '../../types/api';
import { formatMoney } from '../../utils/format';
import {
  getDefaultProductForSegment,
  getInstrumentSegment,
  getProductsForSegment,
  MARKET_SEGMENT_LABELS,
} from '../../utils/segment';

interface OrderTicketProps {
  symbolId: number;
  instrumentKey: string;
  externalLimitPrice?: { price: string; nonce: number } | null;
}

const ORDER_TYPES: OrderType[] = ['MARKET', 'LIMIT', 'SL', 'SL_M', 'TRAILING_SL'];
const TIFS: TimeInForce[] = ['DAY', 'IOC', 'FOK', 'GTC'];

export function OrderTicket({
  symbolId,
  instrumentKey,
  externalLimitPrice,
}: OrderTicketProps) {
  const { accounts, activeAccountId, ticks, positions, instrumentMetaById, refreshAccountState } =
    useMarketStore();
  const pushToast = useToastStore((s) => s.push);

  const segment = getInstrumentSegment(instrumentKey);
  const allowedProducts = getProductsForSegment(segment);
  const meta = instrumentMetaById[symbolId];
  const lotSize = meta ? Math.max(0.0001, Number(meta.lot_size)) : 1;
  const tickSize = meta ? meta.tick_size : '0.05';

  const quoteCurrency = instrumentKey.startsWith('BINANCE:')
    ? 'USDT'
    : instrumentKey.startsWith('NASDAQ:') || instrumentKey.startsWith('NYSE:')
      ? 'USD'
      : 'INR';

  const activeAccount = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];
  const availableCash = activeAccount ? Number(activeAccount.available_cash) : 0;
  const tick = ticks[symbolId];
  const ltp = tick ? Number(tick.ltp) : 0;
  const priceDecimals = ltp > 0 && ltp < 10 ? 4 : 2;

  const [ticketMode, setTicketMode] = useState<'ORDER' | 'GTT'>('ORDER');
  const [side, setSide] = useState<Side>('BUY');
  const [productType, setProductType] = useState<ProductType>(() =>
    getDefaultProductForSegment(segment)
  );
  const [orderType, setOrderType] = useState<OrderType>('MARKET');
  const [qty, setQty] = useState(() => (segment === 'CRYPTO' ? '0.05' : String(lotSize)));
  const [limitPrice, setLimitPrice] = useState('');
  const [triggerPrice, setTriggerPrice] = useState('');
  const [gttDirection, setGttDirection] = useState<'ABOVE' | 'BELOW'>('ABOVE');
  const [trailOffset, setTrailOffset] = useState('');
  const [trailIsPercent, setTrailIsPercent] = useState(false);
  const [tif, setTif] = useState<TimeInForce>('DAY');
  const [leverage, setLeverage] = useState('1');
  const [postOnly, setPostOnly] = useState(false);
  const [reduceOnly, setReduceOnly] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [bracketTarget, setBracketTarget] = useState('');
  const [bracketSl, setBracketSl] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [preview, setPreview] = useState<{
    total_slippage_bps: number;
    total_fees: string;
  } | null>(null);

  useEffect(() => {
    setProductType((prev) =>
      allowedProducts.includes(prev) ? prev : getDefaultProductForSegment(segment)
    );
    setQty(segment === 'CRYPTO' ? '0.05' : String(lotSize));
    setLimitPrice('');
  }, [segment, instrumentKey, lotSize]);

  // Populate Limit Price when user clicks a level in the Order Book
  useEffect(() => {
    if (externalLimitPrice?.price) {
      setTicketMode('ORDER');
      setOrderType('LIMIT');
      setLimitPrice(externalLimitPrice.price);
    }
  }, [externalLimitPrice]);

  const needsLimit = orderType === 'LIMIT' || orderType === 'SL';
  const needsTrigger = orderType === 'SL' || orderType === 'SL_M' || orderType === 'TRAILING_SL';

  const estPrice = needsLimit && limitPrice ? Number(limitPrice) : ltp;
  const parsedQty = Math.max(0, Number(qty) || 0);
  const estNotional = parsedQty * (estPrice || 0);

  const levNum = productType === 'PERP' ? Math.max(1, Number(leverage) || 1) : productType === 'MIS' ? 5 : 1;
  const estMargin = estNotional / levNum;
  const estFee = preview ? Number(preview.total_fees) : segment === 'CRYPTO' ? estNotional * 0.001 : Math.min(20, estNotional * 0.0003);

  useEffect(() => {
    if (!symbolId || parsedQty <= 0) {
      setPreview(null);
      return;
    }
    const timer = window.setTimeout(() => {
      api
        .previewOrder({
          symbol_id: symbolId,
          side,
          qty: String(parsedQty),
          product_type: productType,
          limit_price: needsLimit && limitPrice ? limitPrice : undefined,
        })
        .then((res) => setPreview(res))
        .catch(() => {});
    }, 220);
    return () => window.clearTimeout(timer);
  }, [symbolId, side, parsedQty, productType, needsLimit, limitPrice]);

  const applyPctSizing = (pct: number) => {
    if (estPrice <= 0 || availableCash <= 0) return;
    const budget = availableCash * pct * levNum;
    const rawQty = budget / estPrice;
    if (segment === 'CRYPTO') {
      setQty(rawQty.toFixed(4));
    } else {
      const lots = Math.max(1, Math.floor(rawQty / lotSize));
      setQty(String(lots * lotSize));
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeAccount) {
      pushToast({
        title: 'No active account',
        detail: 'Sign in or ensure a paper account exists.',
        tone: 'bear',
      });
      return;
    }

    setSubmitting(true);
    try {
      if (ticketMode === 'GTT') {
        const gtt = await api.createGtt({
          account_id: activeAccount.id,
          symbol_id: symbolId,
          side,
          order_type: needsLimit ? 'LIMIT' : 'MARKET',
          product_type: productType,
          qty,
          trigger_price: triggerPrice || String(ltp),
          limit_price: needsLimit ? limitPrice || String(ltp) : null,
          trigger_direction: gttDirection,
        });
        pushToast({
          title: `GTT ${gtt.side} ${instrumentKey}`,
          detail: `Triggers ${gtt.trigger_direction} ${gtt.trigger_price}`,
          tone: 'info',
        });
      } else {
        const order = await api.placeOrder({
          account_id: activeAccount.id,
          symbol_id: symbolId,
          side,
          order_type: orderType,
          product_type: productType,
          qty,
          limit_price: needsLimit ? limitPrice || String(ltp) : null,
          trigger_price: needsTrigger ? triggerPrice : null,
          time_in_force: tif,
          post_only: postOnly,
          reduce_only: reduceOnly,
          trail_offset: orderType === 'TRAILING_SL' ? trailOffset : null,
          trail_is_percent: orderType === 'TRAILING_SL' ? trailIsPercent : false,
          bracket_target_price: bracketTarget || null,
          bracket_sl_price: bracketSl || null,
          leverage: productType === 'PERP' ? leverage : null,
        });

        pushToast({
          title: `${order.side} ${instrumentKey} (${order.status})`,
          detail: `${order.qty} @ ${order.avg_fill_price ?? order.limit_price ?? 'MARKET'}`,
          tone: order.status === 'REJECTED' ? 'bear' : side === 'BUY' ? 'bull' : 'info',
        });
      }
      await refreshAccountState();
    } catch (err) {
      pushToast({
        title: ticketMode === 'GTT' ? 'GTT Failed' : 'Order Failed',
        detail: err instanceof Error ? err.message : 'Unknown error',
        tone: 'bear',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const shortSym = instrumentKey.split(':')[1] ?? instrumentKey;
  const activePosition = positions.find(
    (p) => p.symbol_id === symbolId && Number(p.net_qty) !== 0
  );
  const posQty = activePosition ? Number(activePosition.net_qty) : 0;
  const posAvg = activePosition ? Number(activePosition.avg_entry_price) : 0;
  const posUpnl = activePosition && ltp > 0 ? (ltp - posAvg) * posQty : 0;
  const blockedMargin = activeAccount ? Number(activeAccount.blocked_margin) : 0;
  const totalMarginBase = Math.max(1, availableCash + blockedMargin);
  const marginUsedPct = Math.min(100, (blockedMargin / totalMarginBase) * 100);

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-3 p-3 text-xs">
      {/* Order vs GTT Mode Switch */}
      <div className="flex items-center justify-between text-[11px]">
        <div className="flex rounded border border-[#1E2433] bg-[#0B0E14] p-0.5">
          {(['ORDER', 'GTT'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setTicketMode(m)}
              className={`rounded px-2.5 py-0.5 font-semibold transition-colors ${
                ticketMode === m ? 'bg-[#171C28] text-[#EAECEF]' : 'text-[#848E9C]'
              }`}
            >
              {m === 'ORDER' ? 'Regular' : 'GTT'}
            </button>
          ))}
        </div>
        <span className="mono text-[10px] text-[#848E9C]">
          Lot {lotSize} · Tick {tickSize}
        </span>
      </div>

      {/* BUY / SELL Segmented Tabs */}
      <div className="grid grid-cols-2 gap-1 rounded border border-[#1E2433] bg-[#0B0E14] p-1">
        <button
          type="button"
          onClick={() => setSide('BUY')}
          className={`rounded py-1.5 font-bold transition-colors ${
            side === 'BUY' ? 'bg-[#089981] text-white' : 'text-[#848E9C] hover:text-[#EAECEF]'
          }`}
        >
          BUY
        </button>
        <button
          type="button"
          onClick={() => setSide('SELL')}
          className={`rounded py-1.5 font-bold transition-colors ${
            side === 'SELL' ? 'bg-[#F23645] text-white' : 'text-[#848E9C] hover:text-[#EAECEF]'
          }`}
        >
          SELL
        </button>
      </div>

      {/* Product Type */}
      <div>
        <div className="mb-1 flex items-center justify-between text-[11px] text-[#848E9C]">
          <span>{MARKET_SEGMENT_LABELS[segment]} Product</span>
          {tick && <span className="mono">LTP: {ltp.toFixed(priceDecimals)}</span>}
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {allowedProducts.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setProductType(p)}
              className={`rounded border py-1 text-[11px] font-semibold transition-colors ${
                productType === p
                  ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#3B82F6]'
                  : 'border-[#1E2433] bg-[#0B0E14] text-[#848E9C] hover:text-[#EAECEF]'
              }`}
            >
              {p}
            </button>
          ))}
        </div>
      </div>

      {/* Order Type */}
      {ticketMode === 'ORDER' ? (
        <div>
          <label className="mb-1 block text-[11px] text-[#848E9C]">Order Type</label>
          <select
            value={orderType}
            onChange={(e) => setOrderType(e.target.value as OrderType)}
            className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5 text-xs text-[#EAECEF] outline-none focus:border-[#3B82F6]"
          >
            {ORDER_TYPES.map((ot) => (
              <option key={ot} value={ot} className="bg-[#12161F]">
                {ot}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="mb-1 block text-[11px] text-[#848E9C]">Condition</label>
            <select
              value={gttDirection}
              onChange={(e) => setGttDirection(e.target.value as 'ABOVE' | 'BELOW')}
              className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1.5 text-xs text-[#EAECEF]"
            >
              <option value="ABOVE">LTP ≥ Trigger</option>
              <option value="BELOW">LTP ≤ Trigger</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-[#848E9C]">Exec Type</label>
            <select
              value={orderType === 'LIMIT' ? 'LIMIT' : 'MARKET'}
              onChange={(e) => setOrderType(e.target.value as OrderType)}
              className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1.5 text-xs text-[#EAECEF]"
            >
              <option value="MARKET">MARKET</option>
              <option value="LIMIT">LIMIT</option>
            </select>
          </div>
        </div>
      )}

      {/* Qty & Price Inputs */}
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="mb-1 block text-[11px] text-[#848E9C]">Quantity</label>
          <input
            type="number"
            step="any"
            min="0.0001"
            required
            value={qty}
            onChange={(e) => setQty(e.target.value)}
            className="mono w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5 text-xs text-[#EAECEF] outline-none focus:border-[#3B82F6]"
          />
        </div>

        <div>
          <label className="mb-1 block text-[11px] text-[#848E9C]">
            {needsLimit ? `Limit (${quoteCurrency})` : `Market (${quoteCurrency})`}
          </label>
          <input
            type="number"
            step={tickSize}
            disabled={!needsLimit}
            value={needsLimit ? limitPrice : ltp ? ltp.toFixed(priceDecimals) : ''}
            onChange={(e) => setLimitPrice(e.target.value)}
            placeholder={ltp ? ltp.toFixed(priceDecimals) : 'Market'}
            className="mono w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5 text-xs text-[#EAECEF] outline-none focus:border-[#3B82F6] disabled:opacity-50"
          />
        </div>
      </div>

      {/* Segment-Aware Quick Sizing Chips */}
      {segment === 'FNO' ? (
        <div className="grid grid-cols-4 gap-1">
          {[1, 2, 5, 10].map((mult) => (
            <button
              key={mult}
              type="button"
              onClick={() => setQty(String(Number((lotSize * mult).toFixed(4))))}
              className="mono rounded border border-[#1E2433] bg-[#0B0E14] py-1 text-[10px] text-[#848E9C] hover:border-[#3B82F6]/50 hover:text-[#EAECEF]"
            >
              {mult}L
            </button>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-4 gap-1">
          {[0.1, 0.25, 0.5, 1].map((pct) => (
            <button
              key={pct}
              type="button"
              onClick={() => applyPctSizing(pct)}
              className="mono rounded border border-[#1E2433] bg-[#0B0E14] py-1 text-[10px] text-[#848E9C] hover:border-[#3B82F6]/50 hover:text-[#EAECEF]"
            >
              {Math.round(pct * 100)}%
            </button>
          ))}
        </div>
      )}

      {(needsTrigger || ticketMode === 'GTT') && (
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="mb-1 block text-[11px] text-[#848E9C]">Trigger Price</label>
            <input
              type="number"
              step={tickSize}
              required
              value={triggerPrice}
              onChange={(e) => setTriggerPrice(e.target.value)}
              placeholder={ltp ? ltp.toFixed(priceDecimals) : 'Trigger'}
              className="mono w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5 text-xs text-[#EAECEF] outline-none focus:border-[#3B82F6]"
            />
          </div>
          {ticketMode === 'ORDER' && orderType === 'TRAILING_SL' && (
            <div>
              <label className="mb-1 flex items-center justify-between text-[11px] text-[#848E9C]">
                <span>Trail Offset</span>
                <button
                  type="button"
                  onClick={() => setTrailIsPercent((v) => !v)}
                  className="text-[10px] text-[#3B82F6]"
                >
                  {trailIsPercent ? '%' : 'ABS'}
                </button>
              </label>
              <input
                type="number"
                step="any"
                required
                value={trailOffset}
                onChange={(e) => setTrailOffset(e.target.value)}
                placeholder={trailIsPercent ? '1.5' : '10.0'}
                className="mono w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5 text-xs text-[#EAECEF] outline-none focus:border-[#3B82F6]"
              />
            </div>
          )}
        </div>
      )}

      {productType === 'PERP' && ticketMode === 'ORDER' && (
        <div className="space-y-2 rounded border border-[#1E2433] bg-[#0B0E14] p-2.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-[#848E9C]">Leverage</span>
            <div className="flex items-center gap-1.5">
              <span
                className={`rounded px-1.5 py-0.5 text-[9px] font-semibold ${
                  levNum >= 15
                    ? 'bg-[#F23645]/15 text-[#F23645]'
                    : levNum >= 5
                      ? 'bg-[#F59E0B]/15 text-[#F59E0B]'
                      : 'bg-[#089981]/15 text-[#089981]'
                }`}
              >
                {levNum >= 15 ? 'HIGH' : levNum >= 5 ? 'MED' : 'LOW'}
              </span>
              <span className="mono font-bold text-[#F59E0B]">{leverage}x</span>
            </div>
          </div>

          <input
            type="range"
            min="1"
            max="20"
            value={leverage}
            onChange={(e) => setLeverage(e.target.value)}
            style={{
              background: `linear-gradient(to right, ${
                levNum >= 15 ? '#F23645' : '#F59E0B'
              } ${((levNum - 1) / 19) * 100}%, #1E2433 ${((levNum - 1) / 19) * 100}%)`,
            }}
            className="erandil-slider w-full"
          />

          <div className="grid grid-cols-5 gap-1">
            {[1, 2, 5, 10, 20].map((lv) => (
              <button
                key={lv}
                type="button"
                onClick={() => setLeverage(String(lv))}
                className={`mono rounded border py-0.5 text-[10px] font-semibold transition-colors ${
                  levNum === lv
                    ? 'border-[#F59E0B] bg-[#F59E0B]/15 text-[#F59E0B]'
                    : 'border-[#1E2433] bg-[#12161F] text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                {lv}x
              </button>
            ))}
          </div>
        </div>
      )}

      {ticketMode === 'ORDER' && (
        <>
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="text-left text-[11px] text-[#3B82F6] hover:underline"
          >
            {showAdvanced ? '▾ Hide Bracket & TIF' : '▸ Bracket (Target / SL) & TIF'}
          </button>

          {showAdvanced && (
            <div className="space-y-2 rounded border border-[#1E2433] bg-[#0B0E14] p-2.5">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[10px] text-[#848E9C]">Target Price</label>
                  <input
                    type="number"
                    step={tickSize}
                    value={bracketTarget}
                    onChange={(e) => setBracketTarget(e.target.value)}
                    placeholder="Optional"
                    className="mono w-full rounded border border-[#1E2433] bg-[#12161F] px-2 py-1 text-xs text-[#EAECEF] outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[10px] text-[#848E9C]">Stop Loss</label>
                  <input
                    type="number"
                    step={tickSize}
                    value={bracketSl}
                    onChange={(e) => setBracketSl(e.target.value)}
                    placeholder="Optional"
                    className="mono w-full rounded border border-[#1E2433] bg-[#12161F] px-2 py-1 text-xs text-[#EAECEF] outline-none"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <select
                  value={tif}
                  onChange={(e) => setTif(e.target.value as TimeInForce)}
                  className="rounded border border-[#1E2433] bg-[#12161F] px-2 py-1 text-[11px] text-[#EAECEF]"
                >
                  {TIFS.map((t) => (
                    <option key={t} value={t}>
                      TIF: {t}
                    </option>
                  ))}
                </select>
                <label className="flex items-center gap-1 text-[11px] text-[#848E9C]">
                  <input
                    type="checkbox"
                    checked={postOnly}
                    onChange={(e) => setPostOnly(e.target.checked)}
                  />
                  Post-Only
                </label>
                <label className="flex items-center gap-1 text-[11px] text-[#848E9C]">
                  <input
                    type="checkbox"
                    checked={reduceOnly}
                    onChange={(e) => setReduceOnly(e.target.checked)}
                  />
                  Reduce
                </label>
              </div>
            </div>
          )}
        </>
      )}

      {/* Pre-Trade Margin & Fee Breakdown */}
      <div className="space-y-1 rounded border border-[#1E2433] bg-[#0B0E14] p-2.5 text-[11px]">
        <div className="flex items-center justify-between text-[#848E9C]">
          <span>Est. Notional</span>
          <span className="mono font-semibold text-[#EAECEF]">
            {formatMoney(estNotional, quoteCurrency)}
          </span>
        </div>
        <div className="flex items-center justify-between text-[#848E9C]">
          <span>Margin Req {levNum > 1 ? `(${levNum}x)` : ''}</span>
          <span className="mono text-[#EAECEF]">{formatMoney(estMargin, quoteCurrency)}</span>
        </div>
        <div className="flex items-center justify-between text-[#848E9C]">
          <span>Est. Fees/STT</span>
          <span className="mono text-[#EAECEF]">{formatMoney(estFee, quoteCurrency)}</span>
        </div>
        {preview && !needsLimit && (
          <div className="flex items-center justify-between text-[#848E9C]">
            <span>Est. Slippage (L2)</span>
            <span className="mono text-[#F59E0B]">~{preview.total_slippage_bps.toFixed(2)} bps</span>
          </div>
        )}
        {activeAccount && activeAccount.currency !== quoteCurrency && (
          <div className="pt-1 text-[10px] text-[#F59E0B]">
            Tip: Switch account to {quoteCurrency} in top bar for native settlement.
          </div>
        )}
      </div>

      <button
        type="submit"
        disabled={submitting}
        className={`w-full rounded py-2.5 text-xs font-bold text-white transition-colors disabled:opacity-50 ${
          side === 'BUY' ? 'bg-[#089981] hover:bg-[#078470]' : 'bg-[#F23645] hover:bg-[#D92D3B]'
        }`}
      >
        {submitting
          ? 'Submitting...'
          : ticketMode === 'GTT'
            ? `Create GTT ${side} ${shortSym}`
            : `${side} ${shortSym} · ${qty || 0}`}
      </button>

      {/* Account Margin & Symbol Position Snapshot */}
      {activeAccount && (
        <div className="mt-1 space-y-2 rounded border border-[#1E2433] bg-[#0B0E14] p-2.5 text-[11px]">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[#848E9C]">Position ({shortSym})</span>
            {activePosition ? (
              <span
                className={`mono font-semibold ${
                  posUpnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'
                }`}
              >
                {posQty > 0 ? '+' : ''}
                {posQty} ({posUpnl >= 0 ? '+' : ''}
                {formatMoney(posUpnl, activeAccount.currency)})
              </span>
            ) : (
              <span className="mono text-[#848E9C]">Flat (0)</span>
            )}
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[#848E9C]">
              <span>Margin Used</span>
              <span className="mono text-[#EAECEF]">
                {formatMoney(blockedMargin, activeAccount.currency)} ({marginUsedPct.toFixed(1)}%)
              </span>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-[#1E2433]">
              <div
                className="h-full bg-[#3B82F6] transition-all"
                style={{ width: `${marginUsedPct}%` }}
              />
            </div>
          </div>

          {tick && (
            <div className="flex items-center justify-between text-[10px] text-[#848E9C]">
              <span>24h Vol</span>
              <span className="mono text-[#EAECEF]">
                {tick.volume_24h ? Number(tick.volume_24h).toLocaleString() : '—'}
                {tick.open_interest ? ` · OI ${tick.open_interest.toLocaleString()}` : ''}
              </span>
            </div>
          )}
        </div>
      )}
    </form>
  );
}
