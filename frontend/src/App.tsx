import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { ThemeProvider } from './components/ThemeContext';
import { ToastProvider } from './components/ToastRegion';
import { AdminPage } from './features/admin/AdminPage';
import { AuditLogPage } from './features/audit/AuditLogPage';
import { AuthProvider } from './features/auth/AuthContext';
import { ProtectedRoute } from './features/auth/ProtectedRoute';
import { SignInPage } from './features/auth/SignInPage';
import { CatalogPage } from './features/catalog/CatalogPage';
import { LedgerPage } from './features/ledger/LedgerPage';
import { OverviewPage } from './features/overview/OverviewPage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
});

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <ToastProvider>
          <AuthProvider>
            <BrowserRouter>
              <Routes>
                <Route path="/sign-in" element={<SignInPage />} />
                <Route
                  element={
                    <ProtectedRoute>
                      <AppShell />
                    </ProtectedRoute>
                  }
                >
                  <Route index element={<OverviewPage />} />
                  <Route path="catalog" element={<CatalogPage />} />
                  <Route path="ledger" element={<LedgerPage />} />
                  <Route
                    path="audit"
                    element={
                      <ProtectedRoute requiredRole="manager" inline>
                        <AuditLogPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="admin"
                    element={
                      <ProtectedRoute requiredRole="admin" inline>
                        <AdminPage />
                      </ProtectedRoute>
                    }
                  />
                </Route>
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </BrowserRouter>
          </AuthProvider>
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

export default App;
