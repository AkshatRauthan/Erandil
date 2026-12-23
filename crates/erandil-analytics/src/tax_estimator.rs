use serde::Serialize;

#[derive(Debug, Clone)]
pub struct TaxTradeInput {
    pub net_pnl: f64,
    pub gross_sell_turnover: f64,
    pub holding_days: i64,
    pub is_intraday: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct TaxEstimateResult {
    pub enabled: bool,
    pub jurisdiction: String,
    pub segment: String,
    pub gross_realized_pnl: f64,
    pub disallowed_losses: f64,
    pub ltcg_exemption_applied: f64,
    pub taxable_gain_base: f64,
    pub est_income_tax: f64,
    pub est_tds_withheld: f64,
    pub est_post_tax_pnl: f64,
    pub effective_tax_rate_pct: f64,
    pub is_illustrative: bool,
}

const INDIA_CESS_MULT: f64 = 1.04;
const INDIA_EQUITY_LTCG_EXEMPTION_INR: f64 = 125_000.0;

pub fn estimate_tax(
    jurisdiction: &str,
    segment: &str,
    marginal_slab_pct: f64,
    trades: &[TaxTradeInput],
) -> TaxEstimateResult {
    let jur = jurisdiction.trim().to_uppercase();
    let seg = segment.trim().to_uppercase();
    let gross_realized: f64 = trades.iter().map(|t| t.net_pnl).sum();

    if jur == "NONE" || trades.is_empty() {
        return TaxEstimateResult {
            enabled: jur != "NONE",
            jurisdiction: jur,
            segment: seg,
            gross_realized_pnl: gross_realized,
            disallowed_losses: 0.0,
            ltcg_exemption_applied: 0.0,
            taxable_gain_base: gross_realized.max(0.0),
            est_income_tax: 0.0,
            est_tds_withheld: 0.0,
            est_post_tax_pnl: gross_realized,
            effective_tax_rate_pct: 0.0,
            is_illustrative: true,
        };
    }

    let slab = (marginal_slab_pct.clamp(0.0, 50.0)) / 100.0;
    let mut disallowed_losses = 0.0;
    let mut ltcg_exemption_applied = 0.0;
    let taxable_gain_base;
    let est_income_tax;
    let mut est_tds_withheld = 0.0;

    if jur == "IN" {
        match seg.as_str() {
            "CRYPTO" => {
                // India Sec 115BBH: 30% + 4% cess on positive trades only; no loss set-off; 1% TDS on sell turnover
                let wins: f64 = trades.iter().filter(|t| t.net_pnl > 0.0).map(|t| t.net_pnl).sum();
                let losses: f64 = trades
                    .iter()
                    .filter(|t| t.net_pnl < 0.0)
                    .map(|t| t.net_pnl.abs())
                    .sum();
                let sell_turnover: f64 = trades.iter().map(|t| t.gross_sell_turnover.max(0.0)).sum();
                disallowed_losses = losses;
                taxable_gain_base = wins;
                est_income_tax = wins * 0.30 * INDIA_CESS_MULT;
                est_tds_withheld = sell_turnover * 0.01;
            }
            "EQUITY_IN" | "EQUITY" => {
                let stcg_net: f64 = trades
                    .iter()
                    .filter(|t| !t.is_intraday && t.holding_days < 365)
                    .map(|t| t.net_pnl)
                    .sum();
                let ltcg_net: f64 = trades
                    .iter()
                    .filter(|t| !t.is_intraday && t.holding_days >= 365)
                    .map(|t| t.net_pnl)
                    .sum();
                let intraday_net: f64 = trades
                    .iter()
                    .filter(|t| t.is_intraday)
                    .map(|t| t.net_pnl)
                    .sum();

                let stcg_taxable = stcg_net.max(0.0);
                let ltcg_ex = ltcg_net.max(0.0).min(INDIA_EQUITY_LTCG_EXEMPTION_INR);
                ltcg_exemption_applied = ltcg_ex;
                let ltcg_taxable = (ltcg_net - ltcg_ex).max(0.0);
                let intra_taxable = intraday_net.max(0.0);

                taxable_gain_base = stcg_taxable + ltcg_taxable + intra_taxable;
                est_income_tax =
                    (stcg_taxable * 0.20 + ltcg_taxable * 0.125 + intra_taxable * slab)
                        * INDIA_CESS_MULT;
            }
            _ => {
                // F&O / Foreign Equity -> marginal slab + 4% cess on net positive
                let net_pos = gross_realized.max(0.0);
                taxable_gain_base = net_pos;
                est_income_tax = net_pos * slab * INDIA_CESS_MULT;
            }
        }
    } else {
        // US (excludes Wash-Sale adjustments per Phase 2 Lite scope)
        let stcg_net: f64 = trades
            .iter()
            .filter(|t| t.holding_days < 365)
            .map(|t| t.net_pnl)
            .sum();
        let ltcg_net: f64 = trades
            .iter()
            .filter(|t| t.holding_days >= 365)
            .map(|t| t.net_pnl)
            .sum();
        let stcg_taxable = stcg_net.max(0.0);
        let ltcg_taxable = ltcg_net.max(0.0);
        taxable_gain_base = stcg_taxable + ltcg_taxable;
        est_income_tax = stcg_taxable * slab + ltcg_taxable * 0.15;
    }

    let est_post_tax_pnl = gross_realized - est_income_tax;
    let effective_tax_rate_pct = if gross_realized > 1e-6 {
        (est_income_tax / gross_realized) * 100.0
    } else {
        0.0
    };

    TaxEstimateResult {
        enabled: true,
        jurisdiction: jur,
        segment: seg,
        gross_realized_pnl: gross_realized,
        disallowed_losses,
        ltcg_exemption_applied,
        taxable_gain_base,
        est_income_tax,
        est_tds_withheld,
        est_post_tax_pnl,
        effective_tax_rate_pct,
        is_illustrative: true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn india_crypto_vda_disallows_losses_and_applies_31_2_pct() {
        let trades = vec![
            TaxTradeInput { net_pnl: 200_000.0, gross_sell_turnover: 1_000_000.0, holding_days: 5, is_intraday: false },
            TaxTradeInput { net_pnl: -100_000.0, gross_sell_turnover: 500_000.0, holding_days: 3, is_intraday: false },
        ];
        let res = estimate_tax("IN", "CRYPTO", 30.0, &trades);
        assert_eq!(res.gross_realized_pnl, 100_000.0);
        assert_eq!(res.disallowed_losses, 100_000.0);
        assert!((res.est_income_tax - 62_400.0).abs() < 1e-4);
        assert!((res.est_tds_withheld - 15_000.0).abs() < 1e-4);
        assert!((res.effective_tax_rate_pct - 62.4).abs() < 1e-4);
    }

    #[test]
    fn india_equity_applies_ltcg_exemption() {
        let trades = vec![TaxTradeInput {
            net_pnl: 225_000.0,
            gross_sell_turnover: 500_000.0,
            holding_days: 400,
            is_intraday: false,
        }];
        let res = estimate_tax("IN", "EQUITY_IN", 30.0, &trades);
        assert_eq!(res.ltcg_exemption_applied, 125_000.0);
        assert!((res.taxable_gain_base - 100_000.0).abs() < 1e-4);
        assert!((res.est_income_tax - 13_000.0).abs() < 1e-4); // 100k * 12.5% * 1.04
    }

    #[test]
    fn none_jurisdiction_disables_tax() {
        let trades = vec![TaxTradeInput { net_pnl: 50_000.0, gross_sell_turnover: 100_000.0, holding_days: 2, is_intraday: false }];
        let res = estimate_tax("NONE", "CRYPTO", 30.0, &trades);
        assert!(!res.enabled);
        assert_eq!(res.est_income_tax, 0.0);
    }
}
