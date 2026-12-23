use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
};
use erandil_analytics::risk_free::{RiskFreeContext, compute_risk_free_context};
use erandil_analytics::tax_estimator::{TaxEstimateResult, TaxTradeInput, estimate_tax};
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use uuid::Uuid;

use crate::middleware::auth::optional_bearer_user_id;
use crate::modules::journal::handlers::load_enriched_trades;
use crate::state::AppState;

#[derive(Deserialize)]
pub struct TaxEstimateQuery {
    pub account_id: Option<Uuid>,
    pub segment: Option<String>,
    pub jurisdiction: Option<String>,
    pub slab_pct: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TaxEstimateApiResponse {
    #[serde(flatten)]
    pub estimate: TaxEstimateResult,
    pub account_id: Uuid,
    pub currency: String,
    pub risk_free_context: RiskFreeContext,
}

pub async fn get_tax_estimate(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<TaxEstimateQuery>,
) -> Result<Json<TaxEstimateApiResponse>, (StatusCode, String)> {
    let uid: Uuid = match optional_bearer_user_id(&headers, &state)? {
        Some(id) => id,
        None => sqlx::query_scalar("SELECT user_id FROM trading_accounts ORDER BY updated_at DESC LIMIT 1")
            .fetch_optional(&state.pool)
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            .ok_or((StatusCode::NOT_FOUND, "no trading accounts found".to_string()))?,
    };

    let urow = sqlx::query("SELECT tax_jurisdiction, tax_slab_pct FROM users WHERE id = $1")
        .bind(uid)
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten();

    let saved_jur: String = urow
        .as_ref()
        .map(|r| r.get("tax_jurisdiction"))
        .unwrap_or_else(|| "IN".to_string());
    let saved_slab: f64 = urow
        .as_ref()
        .map(|r| r.get::<Decimal, _>("tax_slab_pct").to_f64().unwrap_or(30.0))
        .unwrap_or(30.0);

    let jurisdiction = q
        .jurisdiction
        .as_deref()
        .map(|s| s.trim().to_uppercase())
        .filter(|s| matches!(s.as_str(), "IN" | "US" | "NONE"))
        .unwrap_or(saved_jur);
    let slab_pct = q.slab_pct.unwrap_or(saved_slab).clamp(0.0, 50.0);

    let acc_row = if let Some(aid) = q.account_id {
        sqlx::query("SELECT id, currency, initial_capital FROM trading_accounts WHERE id = $1")
            .bind(aid)
            .fetch_optional(&state.pool)
            .await
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    } else {
        sqlx::query(
            "SELECT id, currency, initial_capital FROM trading_accounts WHERE user_id = $1 AND mode = 'LIVE_PAPER' ORDER BY currency ASC LIMIT 1",
        )
        .bind(uid)
        .fetch_optional(&state.pool)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    }
    .ok_or((StatusCode::NOT_FOUND, "account not found".to_string()))?;

    let account_id: Uuid = acc_row.get("id");
    let currency: String = acc_row.get("currency");
    let initial_capital: f64 = acc_row
        .get::<Decimal, _>("initial_capital")
        .to_f64()
        .unwrap_or(1_000_000.0);

    let seg_filter = q
        .segment
        .as_deref()
        .unwrap_or("ALL")
        .trim()
        .to_uppercase();

    let mut trades = load_enriched_trades(&state, account_id).await.unwrap_or_default();
    if seg_filter != "ALL" && !seg_filter.is_empty() {
        trades.retain(|t| t.segment.eq_ignore_ascii_case(&seg_filter));
    }

    let tax_inputs: Vec<TaxTradeInput> = trades
        .iter()
        .map(|t| {
            let net = t.net_pnl.to_f64().unwrap_or(0.0);
            let exit_p = t.exit_price.to_f64().unwrap_or(0.0);
            let qty = t.qty.to_f64().unwrap_or(0.0);
            let holding_days = (t.closed_at - t.opened_at).num_days().max(0);
            TaxTradeInput {
                net_pnl: net,
                gross_sell_turnover: exit_p * qty,
                holding_days,
                is_intraday: holding_days == 0,
            }
        })
        .collect();

    let estimate = if seg_filter == "ALL" && !trades.is_empty() {
        // Classify per-trade by actual segment so Crypto VDA, Equity, and F&O never mix under one slab
        let mut by_seg: std::collections::HashMap<String, Vec<TaxTradeInput>> =
            std::collections::HashMap::new();
        for (t, inp) in trades.iter().zip(tax_inputs.into_iter()) {
            by_seg.entry(t.segment.to_uppercase()).or_default().push(inp);
        }
        let mut gross = 0.0;
        let mut disallowed = 0.0;
        let mut ltcg_ex = 0.0;
        let mut taxable = 0.0;
        let mut tax = 0.0;
        let mut tds = 0.0;
        for (s, list) in by_seg {
            let sub = estimate_tax(&jurisdiction, &s, slab_pct, &list);
            gross += sub.gross_realized_pnl;
            disallowed += sub.disallowed_losses;
            ltcg_ex += sub.ltcg_exemption_applied;
            taxable += sub.taxable_gain_base;
            tax += sub.est_income_tax;
            tds += sub.est_tds_withheld;
        }
        TaxEstimateResult {
            enabled: jurisdiction != "NONE",
            jurisdiction: jurisdiction.clone(),
            segment: "ALL".to_string(),
            gross_realized_pnl: gross,
            disallowed_losses: disallowed,
            ltcg_exemption_applied: ltcg_ex,
            taxable_gain_base: taxable,
            est_income_tax: tax,
            est_tds_withheld: tds,
            est_post_tax_pnl: gross - tax,
            effective_tax_rate_pct: if gross > 1e-6 { tax / gross * 100.0 } else { 0.0 },
            is_illustrative: true,
        }
    } else {
        estimate_tax(&jurisdiction, &seg_filter, slab_pct, &tax_inputs)
    };
    let actual_return_pct = if initial_capital > 0.0 {
        estimate.gross_realized_pnl / initial_capital * 100.0
    } else {
        0.0
    };
    let span_days = if trades.len() >= 2 {
        let min_t = trades.iter().map(|t| t.opened_at).min().unwrap();
        let max_t = trades.iter().map(|t| t.closed_at).max().unwrap();
        ((max_t - min_t).num_days() as f64).max(1.0)
    } else {
        30.0
    };
    let risk_free_context =
        compute_risk_free_context(&currency, initial_capital, actual_return_pct, span_days);

    Ok(Json(TaxEstimateApiResponse {
        estimate,
        account_id,
        currency,
        risk_free_context,
    }))
}
