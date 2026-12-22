export { ApiError, getStoredTokens, setStoredTokens } from './http';
import { backtestAlertsApi } from './backtestAlerts';
import { coreApi } from './core';
import { developerApi } from './developer';
import { journalProfileApi } from './journalProfile';

export const api = {
  ...coreApi,
  ...journalProfileApi,
  ...backtestAlertsApi,
  ...developerApi,
};
