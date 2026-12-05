import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { ThemeProvider } from './components/ThemeContext';
import { ToastProvider } from './components/ToastRegion';
import { AuthProvider } from './features/auth/AuthContext';
import { ProtectedRoute } from './features/auth/ProtectedRoute';
import { SignInPage } from './features/auth/SignInPage';
import { OverviewPage } from './features/overview/OverviewPage';
import { Module5PlaceholderPage } from './features/placeholders/Module5PlaceholderPage';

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
                  <Route path="catalog" element={<Module5PlaceholderPage section="catalog" />} />
                  <Route path="ledger" element={<Module5PlaceholderPage section="ledger" />} />
                  <Route
                    path="audit"
                    element={
                      <ProtectedRoute requiredRole="manager" inline>
                        <Module5PlaceholderPage section="audit" />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="admin"
                    element={
                      <ProtectedRoute requiredRole="admin" inline>
                        <Module5PlaceholderPage section="admin" />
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
