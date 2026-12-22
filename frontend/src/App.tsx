import { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/layout/AppShell';
import { AlertsPage } from './pages/AlertsPage';
import { AuthPage } from './pages/AuthPage';
import { BacktestPage } from './pages/BacktestPage';
import { JournalPage } from './pages/JournalPage';
import { MarketsPage } from './pages/MarketsPage';
import { OrdersPage } from './pages/OrdersPage';
import { PortfolioPage } from './pages/PortfolioPage';
import { ProfilePage } from './pages/ProfilePage';
import { ReplayPage } from './pages/ReplayPage';
import { ScalperPage } from './pages/ScalperPage';
import { ScreenerPage } from './pages/ScreenerPage';
import { SettingsPage } from './pages/SettingsPage';
import { TerminalPage } from './pages/TerminalPage';
import { VerifiedTearsheetPage } from './pages/VerifiedTearsheetPage';
import { useAuthStore } from './stores/useAuthStore';
import { useMarketStore } from './stores/useMarketStore';

export function App() {
  const { isAuthenticated, isGuestMode, bootstrap } = useAuthStore();
  const { initMarketData, connectWs, disconnectWs } = useMarketStore();
  const canAccessApp = isAuthenticated || isGuestMode;

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    if (!canAccessApp) {
      disconnectWs();
      return;
    }
    void initMarketData();
    connectWs('live');
    return () => {
      disconnectWs();
    };
  }, [canAccessApp, initMarketData, connectWs, disconnectWs]);

  return (
    <BrowserRouter>
      {!canAccessApp ? (
        <Routes>
          <Route path="/u/:handle/:segment" element={<VerifiedTearsheetPage />} />
          <Route path="*" element={<AuthPage />} />
        </Routes>
      ) : (
        <Routes>
          <Route path="/auth" element={<AuthPage />} />
          <Route path="/u/:handle/:segment" element={<VerifiedTearsheetPage />} />
          <Route element={<AppShell />}>
            <Route path="/" element={<TerminalPage />} />
            <Route path="/scalper" element={<ScalperPage />} />
            <Route path="/markets" element={<MarketsPage />} />
            <Route path="/replay" element={<ReplayPage />} />
            <Route path="/backtest" element={<BacktestPage />} />
            <Route path="/alerts" element={<AlertsPage />} />
            <Route path="/journal" element={<JournalPage />} />
            <Route path="/portfolio" element={<PortfolioPage />} />
            <Route path="/orders" element={<OrdersPage />} />
            <Route path="/screener" element={<ScreenerPage />} />
            <Route path="/profile" element={<ProfilePage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      )}
    </BrowserRouter>
  );
}

export default App;
