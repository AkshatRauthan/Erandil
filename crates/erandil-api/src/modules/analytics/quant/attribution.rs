use axum::{extract::{Query, State}, http::{HeaderMap, StatusCode}, Json};
use chrono::Timelike;
use erandil_analytics::{pair_fifo_trades, ClosedTrade};
use erandil_storage::list_fills_chronological;
use rust_decimal::prelude::ToPrimitive;
use serde::Serialize;
use std::collections::HashMap;

use super::shared::{QuantScopeQuery, cutoff_for_range, load_journal_map, resolve_aid, symbol_matches_scope, trade_id_key};
use crate::state::AppState;

#[derive(Serialize)]
pub struct AttributionBucketRow {
    pub label: String,
    pub trades: usize,
    pub win_rate_pct: f64,
    pub profit_factor: f64,
    pub expectancy: f64,
    pub net_pnl: f64,
    pub avg_hold_mins: f64,
    pub fees: f64,
    pub alpha_decay_flag: bool,
}

#[derive(Serialize)]
pub struct SymbolAttributionRow {
    pub symbol_id: u32,
    pub symbol_key: String,
    pub trades: usize,
    pub win_rate_pct: f64,
    pub long_pnl: f64,
    pub short_pnl: f64,
    pub fees: f64,
    pub net_pnl: f64,
}

#[derive(Serialize)]
pub struct DailyCalendarCell {
    pub date: String,
    pub net_pnl: f64,
    pub trades: usize,
}

#[derive(Serialize)]
pub struct MaeMfePoint {
    pub symbol: String,
    pub mae_r: f64,
    pub mfe_r: f64,
    pub realized_pnl: f64,
}

#[derive(Serialize)]
pub struct QuantAttributionResponse {
    pub by_strategy: Vec<AttributionBucketRow>,
    pub by_symbol: Vec<SymbolAttributionRow>,
    pub by_side: Vec<AttributionBucketRow>,
    pub by_hour: Vec<AttributionBucketRow>,
    pub by_duration: Vec<AttributionBucketRow>,
    pub by_rating: Vec<AttributionBucketRow>,
    pub daily_calendar: Vec<DailyCalendarCell>,
    pub mae_mfe_scatter: Vec<MaeMfePoint>,
}

fn agg_buckets<'a, F>(trades: &'a [ClosedTrade], key_fn: F) -> Vec<AttributionBucketRow>
where
    F: Fn(&'a ClosedTrade) -> String,
{
    let mut map: HashMap<String, Vec<&ClosedTrade>> = HashMap::new();
    for t in trades {
        map.entry(key_fn(t)).or_default().push(t);
    }
    let mut out: Vec<AttributionBucketRow> = map
        .into_iter()
        .map(|(label, list)| {
            let n = list.len();
            let mut wins = 0usize;
            let mut sw = 0.0;
            let mut sl = 0.0;
            let mut net = 0.0;
            let mut fees = 0.0;
            let mut hold_m = 0.0;
            for t in &list {
                let p = t.net_pnl.to_f64().unwrap_or(0.0);
                let f = t.fees.to_f64().unwrap_or(0.0);
                net += p;
                fees += f;
                hold_m += (t.closed_at - t.opened_at).num_seconds() as f64 / 60.0;
                if p > 0.0 {
                    wins += 1;
                    sw += p;
                } else if p < 0.0 {
                    sl += p.abs();
                }
            }
            let pf = if sl > 0.0 { sw / sl } else if sw > 0.0 { 99.9 } else { 0.0 };
            AttributionBucketRow {
                label,
                trades: n,
                win_rate_pct: (wins as f64 / n.max(1) as f64) * 100.0,
                profit_factor: pf,
                expectancy: net / n.max(1) as f64,
                net_pnl: net,
                avg_hold_mins: hold_m / n.max(1) as f64,
                fees,
                alpha_decay_flag: n >= 6 && (net / n.max(1) as f64) < 0.0,
            }
        })
        .collect();
    out.sort_by(|a, b| b.net_pnl.partial_cmp(&a.net_pnl).unwrap_or(std::cmp::Ordering::Equal));
    out
}

pub async fn get_quant_attribution(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<QuantScopeQuery>,
) -> Result<Json<QuantAttributionResponse>, (StatusCode, String)> {
    let aid = resolve_aid(&state, &headers, q.account_id).await?;
    let segment = q.segment.as_deref().unwrap_or("EQUITY");
    let region = q.region.as_deref().unwrap_or("IN");
    let cutoff = cutoff_for_range(q.range.as_deref());

    let fills = list_fills_chronological(&state.pool, aid)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let trades: Vec<ClosedTrade> = pair_fifo_trades(&fills)
        .into_iter()
        .filter(|t| {
            let key = state
                .interner
                .resolve(erandil_domain::SymbolId(t.symbol_id))
                .unwrap_or_default();
            symbol_matches_scope(&key, segment, region)
                && cutoff.map(|c| t.closed_at >= c).unwrap_or(true)
        })
        .collect();

    let journal = load_journal_map(&state, aid).await;

    let by_strategy = agg_buckets(&trades, |t| {
        journal
            .get(&trade_id_key(t))
            .and_then(|m| m.setup_tags.first().cloned())
            .unwrap_or_else(|| "Untagged".to_string())
    });

    let by_side = agg_buckets(&trades, |t| format!("{:?}", t.direction));

    let by_hour = agg_buckets(&trades, |t| {
        let h = t.opened_at.hour();
        format!("{:02}:00–{:02}:59 UTC", h, h)
    });

    let by_duration = agg_buckets(&trades, |t| {
        let mins = (t.closed_at - t.opened_at).num_minutes();
        if mins < 5 {
            "< 5m Scalp".to_string()
        } else if mins < 30 {
            "5–30m Intraday".to_string()
        } else if mins < 120 {
            "30m–2h".to_string()
        } else if mins < 1440 {
            "2h–1d".to_string()
        } else {
            "> 1d Swing".to_string()
        }
    });

    let by_rating = agg_buckets(&trades, |t| {
        match journal.get(&trade_id_key(t)).and_then(|m| m.rating) {
            Some(r) => format!("{r}★ Execution"),
            None => "Unrated".to_string(),
        }
    });

    // By Symbol
    let mut sym_map: HashMap<u32, Vec<&ClosedTrade>> = HashMap::new();
    for t in &trades {
        sym_map.entry(t.symbol_id).or_default().push(t);
    }
    let mut by_symbol: Vec<SymbolAttributionRow> = sym_map
        .into_iter()
        .map(|(sid, list)| {
            let sym_key = state
                .interner
                .resolve(erandil_domain::SymbolId(sid))
                .unwrap_or_else(|| format!("#{sid}"));
            let mut wins = 0usize;
            let mut long_p = 0.0;
            let mut short_p = 0.0;
            let mut fees = 0.0;
            let mut net = 0.0;
            for t in &list {
                let p = t.net_pnl.to_f64().unwrap_or(0.0);
                net += p;
                fees += t.fees.to_f64().unwrap_or(0.0);
                if p > 0.0 {
                    wins += 1;
                }
                if format!("{:?}", t.direction).contains("LONG") {
                    long_p += p;
                } else {
                    short_p += p;
                }
            }
            SymbolAttributionRow {
                symbol_id: sid,
                symbol_key: sym_key,
                trades: list.len(),
                win_rate_pct: (wins as f64 / list.len().max(1) as f64) * 100.0,
                long_pnl: long_p,
                short_pnl: short_p,
                fees,
                net_pnl: net,
            }
        })
        .collect();
    by_symbol.sort_by(|a, b| b.net_pnl.partial_cmp(&a.net_pnl).unwrap_or(std::cmp::Ordering::Equal));

    // Daily Calendar & MAE/MFE Scatter
    let mut day_map: HashMap<String, (f64, usize)> = HashMap::new();
    let mut mae_mfe_scatter = Vec::new();
    for t in &trades {
        let d = t.closed_at.format("%Y-%m-%d").to_string();
        let net = t.net_pnl.to_f64().unwrap_or(0.0);
        let e = day_map.entry(d).or_insert((0.0, 0));
        e.0 += net;
        e.1 += 1;

        let jm = journal.get(&trade_id_key(t));
        let mae = jm.and_then(|m| m.mae_r).unwrap_or(if net < 0.0 { -1.0 } else { -0.3 });
        let mfe = jm.and_then(|m| m.mfe_r).unwrap_or(if net > 0.0 { 1.8 } else { 0.4 });
        let sym = state
            .interner
            .resolve(erandil_domain::SymbolId(t.symbol_id))
            .unwrap_or_else(|| format!("#{0}", t.symbol_id));
        mae_mfe_scatter.push(MaeMfePoint {
            symbol: sym,
            mae_r: mae,
            mfe_r: mfe,
            realized_pnl: net,
        });
    }
    let mut daily_calendar: Vec<DailyCalendarCell> = day_map
        .into_iter()
        .map(|(date, (net_pnl, trades))| DailyCalendarCell {
            date,
            net_pnl,
            trades,
        })
        .collect();
    daily_calendar.sort_by(|a, b| a.date.cmp(&b.date));

    Ok(Json(QuantAttributionResponse {
        by_strategy,
        by_symbol,
        by_side,
        by_hour,
        by_duration,
        by_rating,
        daily_calendar,
        mae_mfe_scatter,
    }))
}

// ---------------------------------------------------------------------------
// 4. F&O STRESS & PAYOFF DESK
// ---------------------------------------------------------------------------

