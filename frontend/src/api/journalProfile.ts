import { getStoredTokens, rawRequest } from './http';

export const journalProfileApi = {
  // Deep Trade Journal
  listJournalTrades: (params: {
    accountId: string;
    segment?: string;
    unreviewedOnly?: boolean;
    setupTag?: string;
    emotionTag?: string;
    minRating?: number;
  }) => {
    const qs = new URLSearchParams({ account_id: params.accountId });
    if (params.segment && params.segment !== 'ALL') qs.set('segment', params.segment);
    if (params.unreviewedOnly) qs.set('unreviewed_only', 'true');
    if (params.setupTag) qs.set('setup_tag', params.setupTag);
    if (params.emotionTag) qs.set('emotion_tag', params.emotionTag);
    if (params.minRating) qs.set('min_rating', String(params.minRating));
    return rawRequest<import('../types/workspaces').JournalTrade[]>(
      `/api/v1/journal/trades?${qs.toString()}`
    );
  },
  getTradeReplayContext: (tradeId: string, accountId: string, tf = '5m') =>
    rawRequest<import('../types/workspaces').TradeReplayContext>(
      `/api/v1/journal/trades/${encodeURIComponent(tradeId)}/replay-context?account_id=${accountId}&tf=${tf}`
    ),
  upsertJournalTrade: (
    tradeId: string,
    body: {
      account_id: string;
      symbol_id: number;
      instrument_key: string;
      side: string;
      setup_tags?: string[];
      emotion_tags?: string[];
      execution_rating?: number | null;
      planned_sl?: string | null;
      planned_tp?: string | null;
      markdown_notes?: string;
      study_snapshot_json?: unknown;
    }
  ) =>
    rawRequest<{ saved: boolean; trade_id: string }>(
      `/api/v1/journal/trades/${encodeURIComponent(tradeId)}`,
      { method: 'PATCH', body: JSON.stringify(body) }
    ),
  getJournalAttribution: (accountId: string, segment?: string, tz?: string) => {
    const qs = new URLSearchParams({ account_id: accountId });
    if (segment && segment !== 'ALL') qs.set('segment', segment);
    if (tz) qs.set('tz', tz);
    return rawRequest<import('../types/workspaces').JournalAttributionResponse>(
      `/api/v1/journal/analytics/attribution?${qs.toString()}`
    );
  },

  // User Preferences (Timezone)
  getPreferences: () =>
    rawRequest<import('../utils/timezone').TimezonePreference>('/api/v1/settings/preferences'),
  updatePreferences: (body: Partial<import('../utils/timezone').TimezonePreference>) =>
    rawRequest<import('../utils/timezone').TimezonePreference>('/api/v1/settings/preferences', {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  // Day-Wise Session Log & Execution Timeline
  getJournalCalendar: (params: {
    accountId: string;
    segment: string;
    month: string;
    tz: string;
  }) => {
    const qs = new URLSearchParams({
      account_id: params.accountId,
      segment: params.segment,
      month: params.month,
      tz: params.tz,
    });
    return rawRequest<import('../types/dailyJournal').JournalCalendarResponse>(
      `/api/v1/journal/calendar?${qs.toString()}`
    );
  },
  getJournalDay: (params: {
    date: string;
    accountId: string;
    segment: string;
    tz: string;
  }) => {
    const qs = new URLSearchParams({
      account_id: params.accountId,
      segment: params.segment,
      tz: params.tz,
    });
    return rawRequest<import('../types/dailyJournal').JournalDayResponse>(
      `/api/v1/journal/day/${encodeURIComponent(params.date)}?${qs.toString()}`
    );
  },
  putJournalDay: async (
    date: string,
    body: {
      account_id: string;
      segment: 'EQUITY' | 'FNO' | 'CRYPTO';
      market_tz: string;
      pre_market_notes: string;
      post_market_notes: string;
      rules_for_tomorrow: string[];
      scores_json: import('../types/dailyJournal').DailyScores;
      linked_report_id?: string | null;
      expected_version?: number;
      force?: boolean;
    }
  ): Promise<
    | { ok: true; session: import('../types/dailyJournal').DailySessionRecord }
    | { ok: false; conflict: true; server_session: import('../types/dailyJournal').DailySessionRecord }
  > => {
    const tokens = getStoredTokens();
    const res = await fetch(`/api/v1/journal/day/${encodeURIComponent(date)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...(tokens?.access_token ? { Authorization: `Bearer ${tokens.access_token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    if (res.status === 409) {
      const data = (await res.json()) as import('../types/dailyJournal').VersionConflictError;
      return { ok: false, conflict: true, server_session: data.server_session };
    }
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || `HTTP ${res.status}`);
    }
    const session = (await res.json()) as import('../types/dailyJournal').DailySessionRecord;
    return { ok: true, session };
  },
  getTradeTimeline: (tradeId: string, accountId: string) =>
    rawRequest<import('../types/dailyJournal').TradeTimelineResponse>(
      `/api/v1/journal/trades/${encodeURIComponent(tradeId)}/timeline?account_id=${accountId}`
    ),

  // Integrated Profile Dashboard & Cross-Segment Journal
  getProfileOverview: (params: {
    mode: string;
    range?: string;
    reportingCurrency?: 'INR' | 'USD';
  }) => {
    const qs = new URLSearchParams({ mode: params.mode });
    if (params.range) qs.set('range', params.range);
    if (params.reportingCurrency) qs.set('reporting_currency', params.reportingCurrency);
    return rawRequest<import('../types/profile').ProfileOverviewResponse>(
      `/api/v1/profile/overview?${qs.toString()}`
    );
  },
  getIntegratedCalendar: (params: {
    mode: string;
    month: string;
    tz: string;
    segments?: string[];
  }) => {
    const qs = new URLSearchParams({
      mode: params.mode,
      month: params.month,
      tz: params.tz,
    });
    if (params.segments && params.segments.length > 0) {
      qs.set('segments', params.segments.join(','));
    }
    return rawRequest<import('../types/profile').IntegratedCalendarResponse>(
      `/api/v1/journal/integrated/calendar?${qs.toString()}`
    );
  },
  getIntegratedDay: (params: {
    date: string;
    mode: string;
    tz: string;
    segments?: string[];
  }) => {
    const qs = new URLSearchParams({
      mode: params.mode,
      tz: params.tz,
    });
    if (params.segments && params.segments.length > 0) {
      qs.set('segments', params.segments.join(','));
    }
    return rawRequest<import('../types/profile').IntegratedDayResponse>(
      `/api/v1/journal/integrated/day/${encodeURIComponent(params.date)}?${qs.toString()}`
    );
  },

  // Real FX Engine & Cross-Currency Attribution
  getFxRates: () =>
    rawRequest<import('../types/fx').FxRatesResponse>('/api/v1/fx/rates'),
  getFxAttribution: (params: {
    mode: string;
    baseline?: string;
    usdtMode?: string;
    days?: number;
  }) => {
    const qs = new URLSearchParams({ mode: params.mode });
    if (params.baseline) qs.set('baseline', params.baseline);
    if (params.usdtMode) qs.set('usdt_mode', params.usdtMode);
    if (params.days) qs.set('days', String(params.days));
    return rawRequest<import('../types/fx').FxAttributionResponse>(
      `/api/v1/analytics/fx-attribution?${qs.toString()}`
    );
  },

  getTaxEstimate: (params: {
    accountId?: string;
    segment?: string;
    jurisdiction?: string;
    slabPct?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params.accountId) qs.set('account_id', params.accountId);
    if (params.segment) qs.set('segment', params.segment);
    if (params.jurisdiction) qs.set('jurisdiction', params.jurisdiction);
    if (params.slabPct !== undefined) qs.set('slab_pct', String(params.slabPct));
    return rawRequest<{
      enabled: boolean;
      jurisdiction: string;
      segment: string;
      currency: string;
      gross_realized_pnl: number;
      disallowed_losses: number;
      ltcg_exemption_applied: number;
      taxable_gain_base: number;
      est_income_tax: number;
      est_tds_withheld: number;
      est_post_tax_pnl: number;
      effective_tax_rate_pct: number;
      is_illustrative: boolean;
      risk_free_context: {
        annual_rate_pct: number;
        benchmark_label: string;
        excess_return_pct: number;
        cash_opportunity_cost: number;
      };
    }>(`/api/v1/analytics/tax-estimate?${qs.toString()}`);
  },

  getProfileFxMacro: (params: {
    baseline?: string;
    horizon: string;
    mode: string;
  }) => {
    const qs = new URLSearchParams({
      horizon: params.horizon,
      mode: params.mode,
    });
    if (params.baseline) qs.set('baseline', params.baseline);
    return rawRequest<import('../types/fx').FxMacroResponse>(
      `/api/v1/profile/fx-macro?${qs.toString()}`
    );
  },

};
