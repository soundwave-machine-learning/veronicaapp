import { useEffect } from 'react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import { onlineManager, QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, UNAUTHORIZED_EVENT } from './api';
import { ConfirmProvider } from './components/Confirm';
import { Layout } from './components/Layout';
import { QuickAddProvider } from './components/QuickAdd';
import { ErrorState, Loading } from './components/States';
import { ToastProvider } from './components/Toast';
import { AppointmentPage } from './pages/AppointmentPage';
import { CalendarPage } from './pages/CalendarPage';
import { ClientProfilePage } from './pages/ClientProfilePage';
import { ClientsPage } from './pages/ClientsPage';
import { LoginPage } from './pages/LoginPage';
import { MoneyPage } from './pages/MoneyPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { SettingsPage } from './pages/SettingsPage';
import { TodayPage } from './pages/TodayPage';
import { UpdateBanner } from './pwa/UpdateBanner';
import { useBusinessTime } from './hooks';
import { OfflineSchedule } from './offline/OfflineSchedule';
import { isOfflineEnabled } from './offline/store';

/** How often a visible screen re-reads its data. A change on one device shows on another within ~15 s. */
const SYNC_INTERVAL_MS = 15_000;

// TanStack assumes "online" at start. Opened with no connection, it would then never see the connection
// come back, and the screen would wait for a tap on Try Again. Start from what the browser knows.
if (typeof navigator !== 'undefined') onlineManager.setOnline(navigator.onLine);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Cross-device refresh (SY06-1). Polling, not push: every visible screen re-reads its data from the
      // server every 15 s, and at once when the window gets focus or the connection comes back.
      // Hidden tabs and offline devices do not poll (TanStack pauses them).
      staleTime: 10_000,
      refetchInterval: SYNC_INTERVAL_MS,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: 'always',
      refetchOnReconnect: 'always',
      retry: (count, error) => !(error instanceof ApiError && error.status >= 400 && error.status < 500) && count < 2,
    },
    mutations: {
      // A change is sent at once or fails at once with a plain message. It is never held back while
      // offline and sent later behind the owner's back, and never retried automatically (SY06-3/SY06-4).
      networkMode: 'always',
      retry: 0,
    },
  },
});

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

/**
 * Veronica can't be reached at all. On a device where the owner turned offline mode on, the stored
 * schedule (Sprint-07); otherwise the plain "couldn't reach Veronica" screen.
 */
function NoConnection({ error, onRetry }: { error?: unknown; onRetry: () => void }) {
  if (isOfflineEnabled()) return <OfflineSchedule standalone onRetry={onRetry} />;
  const shown =
    error ?? new ApiError(0, { error: "We couldn't reach Veronica. Please check your internet connection and try again.", code: 'offline' });
  return <ErrorState error={shown} onRetry={onRetry} />;
}

/** Shows the password screen when the server asks for it; otherwise the app. */
function AuthGate() {
  const client = useQueryClient();
  const session = useQuery({ queryKey: ['session'], queryFn: api.session, staleTime: Infinity });

  useEffect(() => {
    // Signed out (or the session ended): forget every signed-in answer before showing the sign-in screen,
    // so nothing private stays in memory and nothing stale is reused after signing in again (SY06-4).
    const onUnauthorized = () => {
      client.removeQueries({ predicate: (query) => query.queryKey[0] !== 'session' });
      client.setQueryData(['session'], { authRequired: true, authenticated: false });
    };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [client]);

  // Opened with no connection: TanStack holds the first request until the device is online again.
  if (session.isPending && session.fetchStatus === 'paused') return <NoConnection onRetry={() => session.refetch()} />;
  if (session.isPending) return <Loading label="Opening Veronica…" />;
  // A failed background refresh keeps the app on screen (the connection line says so); only a first
  // load that failed shows the error screen.
  if (session.data === undefined) {
    // No connection to Veronica at all. On a device where the owner turned offline mode on, show the
    // stored schedule (Sprint-07); otherwise the plain error screen.
    if (session.error instanceof ApiError && session.error.status === 0) return <NoConnection error={session.error} onRetry={() => session.refetch()} />;
    return <ErrorState error={session.error} onRetry={() => session.refetch()} />;
  }
  if (session.data.authRequired && !session.data.authenticated) return <LoginPage />;
  return <BusinessCalendarGate />;
}

/** Waits for the business time zone (SUP-3), so Today and Tomorrow are right from the first screen. */
function BusinessCalendarGate() {
  const time = useBusinessTime();
  if (time.isPending && time.fetchStatus === 'paused') return <NoConnection onRetry={() => time.refetch()} />;
  if (time.isPending) return <Loading label="Opening Veronica…" />;
  if (time.data === undefined) {
    if (time.error instanceof ApiError && time.error.status === 0) return <NoConnection error={time.error} onRetry={() => time.refetch()} />;
    return <ErrorState error={time.error} onRetry={() => time.refetch()} />;
  }

  return (
    <ToastProvider>
      <ConfirmProvider>
        <QuickAddProvider>
          <ScrollToTop />
          <Routes>
            <Route element={<Layout />}>
              <Route index element={<TodayPage />} />
              <Route path="calendar" element={<CalendarPage />} />
              <Route path="clients" element={<ClientsPage />} />
              <Route path="clients/:id" element={<ClientProfilePage />} />
              <Route path="appointments/:id" element={<AppointmentPage />} />
              <Route path="settings" element={<SettingsPage />} />
              <Route path="money" element={<MoneyPage />} />
              <Route path="offline" element={<OfflineSchedule />} />
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Routes>
        </QuickAddProvider>
      </ConfirmProvider>
    </ToastProvider>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <UpdateBanner />
      <BrowserRouter>
        <AuthGate />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
