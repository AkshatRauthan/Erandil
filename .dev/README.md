# Erandil — `.dev` Engineering Documentation

Planning and architecture specifications for **Erandil**, an All-Rust real-time virtual trading platform across **India (Equity, F&O)**, **US (Equity, Options)**, and **Crypto (Spot, Perpetual Futures)**.

## Documents

1. **[00-architecture-and-stack.md](./00-architecture-and-stack.md)** — Locked All-Rust modular monolith stack, Cargo workspace layout, TimescaleDB/Redis roles, and how Erandil mirrors real NSE/BSE broker infrastructure.
2. **[01-data-fetching-plan.md](./01-data-fetching-plan.md)** — Plan 1: ₹0 / \$0 Real-Time + Historical data matrix across India, US, and Crypto, unified schema, hot/cold capture pipelines, and data rollout.
3. **[02-hf-vs-rate-limits-map.md](./02-hf-vs-rate-limits-map.md)** — Plan 2: Exact map of where unthrottled high-frequency tick streaming is possible vs. where symbol caps and REST throttling apply, plus Dynamic Subscription & Local Tick Archive strategies.
4. **[03-problems-and-solutions.md](./03-problems-and-solutions.md)** — Deep dive into 10 major engineering/domain problems (broker auth expiry, symbol caps, off-hours testing, DB tick floods, stale quotes, realistic fills) and their concrete solutions.
5. **[04-complete-system-architecture.md](./04-complete-system-architecture.md)** — Production sharded actor architecture, Equity/Futures/Options/Crypto mechanics, zero-alloc/WS-conflation optimizations, Prometheus/OpenTelemetry monitoring, and Ledger Invariant Auditor.
6. **[05-execution-flows-and-stages.md](./05-execution-flows-and-stages.md)** — End-to-end Market Data, Order/RMS/Matching, and MTM/Liquidation flows + Stage 0–6 production development roadmap.
7. **[06-database-schema-and-ledger.md](./06-database-schema-and-ledger.md)** — Full PostgreSQL OLTP schema, idempotent orders, append-only ledger, Transactional Outbox, and TimescaleDB hypertables & compression policies.
8. **[07-api-and-ws-protocol.md](./07-api-and-ws-protocol.md)** — REST API contract, WebSocket subscribe/conflated-tick protocol, and Zerodha Kite-inspired React terminal layout.
9. **[08-security-deployment-and-runbooks.md](./08-security-deployment-and-runbooks.md)** — Argon2id/AES-256-GCM secrets security, property/invariant & `erandil-bench` load testing, and Stage 0 local Docker Compose stack.
10. **[09-api-providers-matrix.md](./09-api-providers-matrix.md)** — Complete table & Excalidraw chart of all free APIs (Binance, Alpaca, Finnhub, Upstox, Angel One, DhanHQ, Yahoo `.NS`, NSE Bhavcopy), their limits, and catches.
11. **[10-trade-execution-infra-plan.md](./10-trade-execution-infra-plan.md)** — Complete Trade Execution Infrastructure plan: all order types (`Market`, `Limit`, `SL`, `SL-M`, `Trailing SL`, `Bracket/OCO`, `Cover`, `GTT`), validity (`IOC`/`FOK`/`DAY`/`GTC`), `Modify`, L2 partial fills, hedged option margin, multi-leg baskets, and E1–E4 build stages.
12. **[11-next-phase-roadmap.md](./11-next-phase-roadmap.md)** — Principal Quant Product & Architecture Specification (`v2.0`): P0–P3 priorities and 90-Day Sprint Plan.
13. **[12-sprint1-p0-hardening-plan.md](./12-sprint1-p0-hardening-plan.md)** — Sprint 1 (P0) Plan: Execution Realism (`ExecutionModel`, `LatencyQueue`), Hard Pre-Trade RMS, Feed Resilience, and Settlement/TimescaleDB.
14. **[13-step2-ai-coach-plan.md](./13-step2-ai-coach-plan.md)** — Step 2 (P1) Plan: AI Behavioral & Quant Trade Coach (`CoachSnapshot`, `TiltSentinel`, Automated Coaching Reports, and Tool-Calling Copilot).
15. **[14-step3-dev-platform-plan.md](./14-step3-dev-platform-plan.md)** — Step 3 (P1/P2) Plan: API Hardening (Idempotency, Token Bucket, RBAC, OpenAPI 3.1), Standalone Developer Portal, `erandil-py`, and `@erandil/sdk`.
16. **[15-step4-quant-research-plan.md](./15-step4-quant-research-plan.md)** — Step 4 (P2) Plan: Institutional Quant Research Engine (Walk-Forward Analysis, 2D Parameter Sensitivity Heatmaps, and Multi-Asset Portfolio Basket Backtester).
17. **[16-step5-verified-prop-plan.md](./16-step5-verified-prop-plan.md)** — Step 5 (P3) Plan: Cryptographically Verifiable Track Records (SHA-256 Hash-Chained Ledger), Public Tearsheets (`/u/:handle/:segment`), and Prop-Firm Evaluation Sandbox.
18. **[session-log.md](./session-log.md)** — Complete exported architecture, planning, and build conversation log.
