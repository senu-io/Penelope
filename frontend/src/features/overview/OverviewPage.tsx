import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../../components/Icon';
import { ApiError, dashboardApi } from '../../lib/api';
import { useAuth } from '../auth/AuthContext';
import { CategoryValuationChart } from './CategoryValuationChart';
import { KpiStrip } from './KpiStrip';
import { LowStockTable } from './LowStockTable';
import { RecentMovementsList } from './RecentMovementsList';

export const DASHBOARD_SUMMARY_QUERY_KEY = ['dashboard', 'summary'] as const;

function OverviewSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading operational overview" className="space-y-6">
      <div className="grid grid-cols-1 divide-y divide-line border-y border-line sm:grid-cols-2 lg:grid-cols-4 lg:divide-x lg:divide-y-0">
        {[0, 1, 2, 3].map((idx) => (
          <div key={idx} className="space-y-2 py-4 lg:px-5 first:lg:pl-0 last:lg:pr-0">
            <div className="h-3 w-24 rounded-control bg-elevated" />
            <div className="h-7 w-32 rounded-control bg-elevated" />
            <div className="h-3 w-36 rounded-control bg-elevated" />
          </div>
        ))}
      </div>
      <div className="h-72 rounded-panel border border-line bg-elevated" />
      <div className="h-48 rounded-panel border border-line bg-elevated" />
    </div>
  );
}

export function OverviewPage() {
  const { clearSession } = useAuth();
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );
  const [showSkeleton, setShowSkeleton] = useState(false);

  const query = useQuery({
    queryKey: DASHBOARD_SUMMARY_QUERY_KEY,
    queryFn: dashboardApi.summary,
    staleTime: 15_000,
    refetchOnWindowFocus: true,
  });

  useEffect(() => {
    if (query.error instanceof ApiError && query.error.status === 401) {
      clearSession();
    }
  }, [query.error, clearSession]);

  useEffect(() => {
    function handleOnline() {
      setIsOffline(false);
    }
    function handleOffline() {
      setIsOffline(true);
    }
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // delay loading placeholders by 300ms so fast local responses do not flash
  useEffect(() => {
    if (!query.isPending) {
      setShowSkeleton(false);
      return;
    }
    const timer = window.setTimeout(() => setShowSkeleton(true), 300);
    return () => window.clearTimeout(timer);
  }, [query.isPending]);

  const data = query.data;
  const isFirstRunEmpty =
    data !== undefined && data.active_sku_count === 0 && data.recent_movements.length === 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-primary">Overview</h1>
          <p className="mt-0.5 text-xs text-quiet">
            Warehouse inventory valuation, low-stock triage, and recent ledger movements
          </p>
        </div>

        <button
          type="button"
          onClick={() => void query.refetch()}
          disabled={query.isFetching}
          className="inline-flex items-center gap-1.5 rounded-control border border-line bg-surface px-3 py-1.5 text-xs font-medium text-primary hover:bg-elevated disabled:opacity-50 transition-colors duration-150 motion-reduce:transition-none"
        >
          <Icon name="arrows-clockwise" size={14} />
          <span>{query.isFetching ? 'Refreshing...' : 'Refresh'}</span>
        </button>
      </div>

      {isOffline && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-panel border border-line bg-surface px-4 py-3 text-sm text-primary"
        >
          <Icon name="warning" size={16} className="text-state-warning" />
          <p>You are currently offline. Data may be stale until connection returns.</p>
        </div>
      )}

      {query.isPending && showSkeleton && <OverviewSkeleton />}

      {query.isError && !data && (
        <section
          role="alert"
          className="rounded-panel border border-line bg-surface p-6"
        >
          <div className="flex items-start gap-3">
            <Icon name="warning-octagon" size={18} className="mt-0.5 text-state-critical" />
            <div className="space-y-3">
              <div>
                <h2 className="text-base font-semibold text-primary">
                  Unable to load operational overview
                </h2>
                <p className="mt-1 text-sm text-quiet">
                  {query.error instanceof Error
                    ? query.error.message
                    : 'The server did not return dashboard metrics.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void query.refetch()}
                className="rounded-control border border-line bg-page px-3.5 py-1.5 text-sm font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
              >
                Retry
              </button>
            </div>
          </div>
        </section>
      )}

      {isFirstRunEmpty && (
        <section className="rounded-panel border border-line bg-surface p-6">
          <h2 className="text-base font-semibold text-primary">No inventory recorded yet</h2>
          <p className="mt-1.5 max-w-xl text-sm text-quiet">
            Add products in the catalog or import a CSV or JSON inventory file to populate
            warehouse valuation and movement metrics.
          </p>
          <div className="mt-4">
            <Link
              to="/catalog"
              className="inline-flex items-center rounded-control border border-line bg-page px-3.5 py-1.5 text-sm font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
            >
              Open Catalog
            </Link>
          </div>
        </section>
      )}

      {data && !isFirstRunEmpty && (
        <>
          <KpiStrip summary={data} />
          <CategoryValuationChart items={data.category_valuations} />
          <LowStockTable items={data.low_stock_items} />
          <RecentMovementsList items={data.recent_movements} />
        </>
      )}
    </div>
  );
}
