import type { ReactNode } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from './AuthContext';

interface ProtectedRouteProps {
  children: ReactNode;
  requiredRole?: 'manager' | 'admin';
  inline?: boolean;
}

export function ProtectedRoute({ children, requiredRole, inline = false }: ProtectedRouteProps) {
  const { isAuthenticated, isLoading, permissions } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className={inline ? 'py-12' : 'min-h-dvh bg-page text-primary p-6'} aria-busy="true">
        <span className="sr-only">Checking session</span>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/sign-in" state={{ from: location }} replace />;
  }

  const denied =
    (requiredRole === 'admin' && !permissions.is_admin) ||
    (requiredRole === 'manager' && !permissions.can_manage);

  if (denied) {
    const needed = requiredRole === 'admin' ? 'Administrator' : 'Manager or Administrator';
    return (
      <div
        className={
          inline
            ? 'flex items-center justify-center py-12'
            : 'min-h-dvh bg-page text-primary flex items-center justify-center p-6'
        }
      >
        <section className="w-full max-w-md rounded-panel border border-line bg-surface p-6">
          <h1 className="text-xl font-semibold">Access restricted</h1>
          <p className="mt-2 text-quiet">
            This screen requires {needed} permissions. Contact an administrator if your role needs
            to be updated.
          </p>
          <div className="mt-5">
            <Link
              to="/"
              className="inline-flex items-center rounded-control border border-line bg-page px-3.5 py-1.5 text-sm font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
            >
              Return to Overview
            </Link>
          </div>
        </section>
      </div>
    );
  }

  return <>{children}</>;
}
