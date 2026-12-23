use rust_decimal::Decimal;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FillSource {
    IdealLtp,
    L2BookWalk,
    SyntheticFallback,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OrderTif {
    Day,
    Gtc,
    Ioc,
    Fok,
}

#[derive(Debug, Clone, Copy)]
pub struct BookLevel {
    pub price: Decimal,
    pub qty: Decimal,
}

#[derive(Debug, Clone)]
pub struct BookWalkResult {
    pub rejected_fok: bool,
    pub filled_qty: Decimal,
    pub remaining_qty: Decimal,
    pub vwap_price: Decimal,
    pub reference_l1_price: Decimal,
    pub slippage_bps: Decimal,
    pub levels_swept: i16,
    pub slices: Vec<(Decimal, Decimal)>,
    pub source: FillSource,
}

/// Deterministic L2 book-walk matching helper.
/// `levels` must be ordered best-first (asks ascending for Buy, bids descending for Sell).
pub fn walk_order_book(
    is_buy: bool,
    order_qty: Decimal,
    limit_price: Option<Decimal>,
    tif: OrderTif,
    levels: &[BookLevel],
    fallback_ltp: Decimal,
) -> BookWalkResult {
    if order_qty <= Decimal::ZERO {
        return BookWalkResult {
            rejected_fok: false,
            filled_qty: Decimal::ZERO,
            remaining_qty: Decimal::ZERO,
            vwap_price: fallback_ltp,
            reference_l1_price: fallback_ltp,
            slippage_bps: Decimal::ZERO,
            levels_swept: 0,
            slices: Vec::new(),
            source: FillSource::IdealLtp,
        };
    }

    let eligible = |price: Decimal| match limit_price {
        None => true,
        Some(lim) if is_buy => price <= lim,
        Some(lim) => price >= lim,
    };

    // Stale/empty book fallback -> synthetic spread impact
    if levels.is_empty() {
        let half_spread_bps = Decimal::from(5); // 5 bps fallback
        let sign = if is_buy { Decimal::ONE } else { -Decimal::ONE };
        let px = fallback_ltp * (Decimal::ONE + sign * half_spread_bps / Decimal::from(10_000));
        return BookWalkResult {
            rejected_fok: false,
            filled_qty: order_qty,
            remaining_qty: Decimal::ZERO,
            vwap_price: px,
            reference_l1_price: fallback_ltp,
            slippage_bps: half_spread_bps,
            levels_swept: 1,
            slices: vec![(px, order_qty)],
            source: FillSource::SyntheticFallback,
        };
    }

    let ref_l1 = levels[0].price;

    if tif == OrderTif::Fok {
        let avail: Decimal = levels
            .iter()
            .filter(|l| eligible(l.price))
            .map(|l| l.qty)
            .sum();
        if avail < order_qty {
            return BookWalkResult {
                rejected_fok: true,
                filled_qty: Decimal::ZERO,
                remaining_qty: order_qty,
                vwap_price: ref_l1,
                reference_l1_price: ref_l1,
                slippage_bps: Decimal::ZERO,
                levels_swept: 0,
                slices: Vec::new(),
                source: FillSource::L2BookWalk,
            };
        }
    }

    let mut remaining = order_qty;
    let mut filled = Decimal::ZERO;
    let mut notional = Decimal::ZERO;
    let mut swept: i16 = 0;
    let mut slices = Vec::new();
    let mut last_px = ref_l1;

    for lvl in levels {
        if remaining <= Decimal::ZERO || !eligible(lvl.price) {
            break;
        }
        let take = remaining.min(lvl.qty.max(Decimal::ZERO));
        if take > Decimal::ZERO {
            slices.push((lvl.price, take));
            filled += take;
            notional += lvl.price * take;
            remaining -= take;
            swept += 1;
            last_px = lvl.price;
        }
    }

    // Market order exceeding visible L2 depth -> tail penalty of 20 bps past last level
    if limit_price.is_none() && remaining > Decimal::ZERO {
        let sign = if is_buy { Decimal::ONE } else { -Decimal::ONE };
        let tail_px = last_px * (Decimal::ONE + sign * Decimal::from(20) / Decimal::from(10_000));
        slices.push((tail_px, remaining));
        filled += remaining;
        notional += tail_px * remaining;
        remaining = Decimal::ZERO;
        swept += 1;
    }

    let vwap = if filled > Decimal::ZERO {
        notional / filled
    } else {
        ref_l1
    };

    let side_sign = if is_buy { Decimal::ONE } else { -Decimal::ONE };
    let slippage_bps = if ref_l1 > Decimal::ZERO && filled > Decimal::ZERO {
        side_sign * (vwap - ref_l1) / ref_l1 * Decimal::from(10_000)
    } else {
        Decimal::ZERO
    };

    BookWalkResult {
        rejected_fok: false,
        filled_qty: filled,
        remaining_qty: if tif == OrderTif::Ioc {
            Decimal::ZERO
        } else {
            remaining
        },
        vwap_price: vwap,
        reference_l1_price: ref_l1,
        slippage_bps,
        levels_swept: swept,
        slices,
        source: FillSource::L2BookWalk,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sweeps_multiple_levels_and_computes_vwap_slippage() {
        let asks = vec![
            BookLevel { price: Decimal::from(100), qty: Decimal::from(10) },
            BookLevel { price: Decimal::from(102), qty: Decimal::from(10) },
        ];
        let res = walk_order_book(true, Decimal::from(15), None, OrderTif::Day, &asks, Decimal::from(100));
        assert!(!res.rejected_fok);
        assert_eq!(res.filled_qty, Decimal::from(15));
        assert_eq!(res.levels_swept, 2);
        // (10*100 + 5*102) / 15 = 1510 / 15 = 100.6666...
        assert!(res.vwap_price > Decimal::from(100) && res.vwap_price < Decimal::from(101));
        assert!(res.slippage_bps > Decimal::from(60));
    }

    #[test]
    fn fok_rejects_when_insufficient_depth() {
        let asks = vec![BookLevel { price: Decimal::from(100), qty: Decimal::from(5) }];
        let res = walk_order_book(true, Decimal::from(10), None, OrderTif::Fok, &asks, Decimal::from(100));
        assert!(res.rejected_fok);
        assert_eq!(res.filled_qty, Decimal::ZERO);
    }

    #[test]
    fn limit_ioc_cancels_remainder() {
        let asks = vec![
            BookLevel { price: Decimal::from(100), qty: Decimal::from(5) },
            BookLevel { price: Decimal::from(105), qty: Decimal::from(10) },
        ];
        let res = walk_order_book(
            true,
            Decimal::from(10),
            Some(Decimal::from(101)),
            OrderTif::Ioc,
            &asks,
            Decimal::from(100),
        );
        assert_eq!(res.filled_qty, Decimal::from(5));
        assert_eq!(res.remaining_qty, Decimal::ZERO);
    }

    #[test]
    fn empty_book_uses_synthetic_fallback() {
        let res = walk_order_book(true, Decimal::from(10), None, OrderTif::Day, &[], Decimal::from(200));
        assert_eq!(res.source, FillSource::SyntheticFallback);
        assert_eq!(res.slippage_bps, Decimal::from(5));
    }
}
