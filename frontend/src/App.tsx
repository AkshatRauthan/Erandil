import { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { AuthPage } from './pages/AuthPage';
import { OptionChainPage } from './pages/OptionChainPage';
import { OrdersPage } from './pages/OrdersPage';
import { PortfolioPage } from './pages/PortfolioPage';
import { ReplayPage } from './pages/ReplayPage';
import { ScreenerPage } from './pages/ScreenerPage';
import { SettingsPage } from './pages/SettingsPage';
import { TerminalPage } from './pages/TerminalPage';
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
          <Route path="*" element={<AuthPage />} />
        </Routes>
      ) : (
        <Routes>
          <Route path="/auth" element={<AuthPage />} />
          <Route element={<AppShell />}>
            <Route path="/" element={<TerminalPage />} />
            <Route path="/option-chain" element={<OptionChainPage />} />
            <Route path="/replay" element={<ReplayPage />} />
            <Route path="/portfolio" element={<PortfolioPage />} />
            <Route path="/orders" element={<OrdersPage />} />
            <Route path="/screener" element={<ScreenerPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      )}
    </BrowserRouter>
  );
}

export default App;
