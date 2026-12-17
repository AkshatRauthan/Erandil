use chrono::{DateTime, Utc};
use erandil_domain::{MarketTick, SymbolInterner};
use erandil_storage::query_candles_before;
use rust_decimal::prelude::ToPrimitive;
use rust_decimal::Decimal;
use sqlx::{PgPool, Row};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::{broadcast, mpsc};
use uuid::Uuid;

use super::order_queue::{DevStreamEvent, QueuedOrderCommand};
use super::webhook_dispatcher::WebhookEvent;

pub fn spawn_strategy_runner(
    pool: PgPool,
    interner: Arc<SymbolInterner>,
    mut live_tick_rx: broadcast::Receiver<MarketTick>,
    order_queue_tx: mpsc::Sender<QueuedOrderCommand>,
    webhook_tx: broadcast::Sender<WebhookEvent>,
    dev_ws_tx: broadcast::Sender<DevStreamEvent>,
) {
    tokio::spawn(async move {
        let mut last_eval: HashMap<Uuid, i64> = HashMap::new();
        let mut closes_by_sym: HashMap<u32, Vec<f64>> = HashMap::new();

        while let Ok(tick) = live_tick_rx.recv().await {
            let px = match tick.ltp.to_f64() {
                Some(v) if v > 0.0 => v,
                _ => continue,
            };
            let entry = closes_by_sym.entry(tick.symbol_id.0).or_default();
            entry.push(px);
            if entry.len() > 120 {
                entry.remove(0);
            }

            let Some(inst_key) = interner.resolve(tick.symbol_id) else {
                continue;
            };

            // Check every 10s per active deployment on this instrument
            let now_ts = Utc::now().timestamp();
            let deployments = sqlx::query(
                r#"
                SELECT id, user_id, account_id, strategy_name, segment, timeframe,
                       max_daily_loss::float8 AS max_daily_loss, daily_realized_pnl::float8 AS daily_realized_pnl
                FROM strategy_deployments
                WHERE status = 'RUNNING' AND instrument_key = $1
                "#,
            )
            .bind(&inst_key)
            .fetch_all(&pool)
            .await
            .unwrap_or_default();

            for row in deployments {
                let dep_id: Uuid = row.get("id");
                let tf: String = row.get("timeframe");
                let tf_secs: i64 = match tf.as_str() {
                    "3m" => 180,
                    "5m" => 300,
                    "15m" => 900,
                    "1h" => 3600,
                    "1d" => 86400,
                    _ => 60,
                };
                let bar_bucket = now_ts - (now_ts % tf_secs);
                if last_eval.get(&dep_id).copied() == Some(bar_bucket) {
                    continue;
                }
                last_eval.insert(dep_id, bar_bucket);

                let user_id: Uuid = row.get("user_id");
                let account_id: Uuid = row.get("account_id");
                let strategy_name: String = row.get("strategy_name");
                let segment: String = row.get("segment");
                let max_daily_loss: f64 = row.try_get("max_daily_loss").unwrap_or(10_000.0);
                let daily_pnl: f64 = row.try_get("daily_realized_pnl").unwrap_or(0.0);

                // Guardrail: Max Daily Loss
                if daily_pnl <= -max_daily_loss {
                    let _ = sqlx::query(
                        "UPDATE strategy_deployments SET status = 'KILLED', last_error = 'Max daily loss guardrail hit', updated_at = NOW() WHERE id = $1",
                    )
                    .bind(dep_id)
                    .execute(&pool)
                    .await;
                    let _ = sqlx::query(
                        "INSERT INTO strategy_execution_logs (deployment_id, level, message) VALUES ($1, 'GUARDRAIL', 'Max daily loss hit; strategy killed')",
                    )
                    .bind(dep_id)
                    .execute(&pool)
                    .await;
                    let _ = webhook_tx.send(WebhookEvent {
                        user_id,
                        event_type: "strategy.killed".to_string(),
                        payload: serde_json::json!({
                            "deployment_id": dep_id,
                            "strategy_name": strategy_name,
                            "reason": "max_daily_loss",
                        }),
                    });
                    continue;
                }

                // Compute live EMA9 / EMA21 / RSI14 from recent candles + tick
                let mut series = query_candles_before(&pool, tick.symbol_id, &tf, 40, None)
                    .await
                    .unwrap_or_default()
                    .into_iter()
                    .filter_map(|c| c.close.to_f64())
                    .collect::<Vec<f64>>();
                series.push(px);

                let ema9 = calc_ema(&series, 9);
                let ema21 = calc_ema(&series, 21);
                let rsi14 = calc_rsi(&series, 14);
                let ind_json = serde_json::json!({
                    "LTP": (px * 100.0).round() / 100.0,
                    "EMA9": (ema9 * 100.0).round() / 100.0,
                    "EMA21": (ema21 * 100.0).round() / 100.0,
                    "RSI14": (rsi14 * 10.0).round() / 10.0,
                });

                let _ = sqlx::query(
                    r#"
                    UPDATE strategy_deployments
                    SET last_bar_ts = $2,
                        indicator_state_json = $3,
                        updated_at = NOW()
                    WHERE id = $1
                    "#,
                )
                .bind(dep_id)
                .bind(DateTime::<Utc>::from_timestamp(bar_bucket, 0))
                .bind(&ind_json)
                .execute(&pool)
                .await;

                let _ = dev_ws_tx.send(DevStreamEvent {
                    channel: format!("strategies.{dep_id}"),
                    event_type: "strategy.tick".to_string(),
                    data: serde_json::json!({
                        "deployment_id": dep_id,
                        "instrument_key": inst_key,
                        "indicators": ind_json,
                    }),
                });

                // Evaluate crossover signal on bar close
                if series.len() >= 22 {
                    let prev_slice = &series[..series.len() - 1];
                    let prev_e9 = calc_ema(prev_slice, 9);
                    let prev_e21 = calc_ema(prev_slice, 21);
                    let signal_side = if prev_e9 <= prev_e21 && ema9 > ema21 {
                        Some("BUY")
                    } else if prev_e9 >= prev_e21 && ema9 < ema21 {
                        Some("SELL")
                    } else {
                        None
                    };

                    if let Some(side) = signal_side {
                        let _ = sqlx::query(
                            "UPDATE strategy_deployments SET last_signal_ts = NOW(), last_signal_side = $2 WHERE id = $1",
                        )
                        .bind(dep_id)
                        .bind(side)
                        .execute(&pool)
                        .await;
                        let _ = sqlx::query(
                            "INSERT INTO strategy_execution_logs (deployment_id, level, message, indicator_snapshot) VALUES ($1, 'SIGNAL', $2, $3)",
                        )
                        .bind(dep_id)
                        .bind(format!("EMA9/21 {side} crossover @ {px:.2}"))
                        .bind(&ind_json)
                        .execute(&pool)
                        .await;

                        let _ = webhook_tx.send(WebhookEvent {
                            user_id,
                            event_type: "strategy.signal".to_string(),
                            payload: serde_json::json!({
                                "deployment_id": dep_id,
                                "strategy_name": strategy_name,
                                "instrument_key": inst_key,
                                "side": side,
                                "price": px,
                                "indicators": ind_json,
                            }),
                        });

                        let qty = if segment == "CRYPTO" {
                            Decimal::new(5, 2)
                        } else if segment == "FNO" {
                            Decimal::new(75, 0)
                        } else {
                            Decimal::ONE
                        };
                        let prod = match segment.as_str() {
                            "CRYPTO" => "PERP",
                            "FNO" => "NRML",
                            _ => "MIS",
                        };

                        let _ = order_queue_tx
                            .send(QueuedOrderCommand {
                                idempotency_key: format!("strat:{dep_id}:{bar_bucket}:{side}"),
                                user_id,
                                account_id,
                                segment,
                                source: "STRATEGY".to_string(),
                                source_ref_id: Some(dep_id),
                                priority: 5,
                                symbol_id: tick.symbol_id.0,
                                side: side.to_string(),
                                order_type: "MARKET".to_string(),
                                product_type: prod.to_string(),
                                qty,
                                limit_price: None,
                                strategy_name: Some(strategy_name),
                                indicator_snapshot: Some(ind_json),
                            })
                            .await;
                    }
                }
            }
        }
    });
}

fn calc_ema(vals: &[f64], period: usize) -> f64 {
    if vals.is_empty() {
        return 0.0;
    }
    let k = 2.0 / (period as f64 + 1.0);
    let mut ema = vals[0];
    for &v in &vals[1..] {
        ema = v * k + ema * (1.0 - k);
    }
    ema
}

fn calc_rsi(vals: &[f64], period: usize) -> f64 {
    if vals.len() <= period {
        return 50.0;
    }
    let start = vals.len() - period;
    let mut gains = 0.0;
    let mut losses = 0.0;
    for i in start..vals.len() {
        let d = vals[i] - vals[i - 1];
        if d > 0.0 {
            gains += d;
        } else {
            losses += d.abs();
        }
    }
    let avg_g = gains / period as f64;
    let avg_l = losses / period as f64;
    if avg_l == 0.0 {
        100.0
    } else {
        let rs = avg_g / avg_l;
        100.0 - (100.0 / (1.0 + rs))
    }
}
