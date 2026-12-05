import { Icon } from '../../components/Icon';
import { formatEur, formatQuantity } from '../../lib/format';
import type { DashboardSummaryResponse } from '../../lib/types';

interface KpiStripProps {
  summary: DashboardSummaryResponse;
}

export function KpiStrip({ summary }: KpiStripProps) {
  const categoryCount = summary.category_valuations.length;
  const hasLowStock = summary.low_stock_count > 0;

  return (
    <section
      aria-label="Inventory metrics"
      className="grid grid-cols-1 divide-y divide-line border-y border-line sm:grid-cols-2 lg:grid-cols-4 lg:divide-x lg:divide-y-0"
    >
      <div className="py-4 lg:px-5 lg:pl-0">
        <p className="text-xs font-medium text-quiet">Total valuation</p>
        <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-primary">
          {formatEur(summary.total_inventory_value_eur)}
        </p>
        <p className="mt-1 text-xs text-quiet">Active catalog cost basis</p>
      </div>

      <div className="py-4 lg:px-5">
        <p className="text-xs font-medium text-quiet">Active SKUs</p>
        <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-primary">
          {formatQuantity(summary.active_sku_count, false)}
        </p>
        <p className="mt-1 text-xs text-quiet">
          Tracked across {categoryCount} {categoryCount === 1 ? 'category' : 'categories'}
        </p>
      </div>

      <div className="py-4 lg:px-5">
        <p className="text-xs font-medium text-quiet">Below reorder point</p>
        <p
          className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
            hasLowStock ? 'text-state-warning' : 'text-primary'
          }`}
        >
          {formatQuantity(summary.low_stock_count, false)}
        </p>
        <p className="mt-1 flex items-center gap-1 text-xs text-quiet">
          {hasLowStock ? (
            <>
              <Icon name="warning" size={12} className="text-state-warning" />
              <span>Items needing restock</span>
            </>
          ) : (
            <span>All items above threshold</span>
          )}
        </p>
      </div>

      <div className="py-4 lg:px-5 lg:pr-0">
        <p className="text-xs font-medium text-quiet">7-day movements</p>
        <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-primary">
          {formatQuantity(summary.movements_7d_count, false)}
        </p>
        <p className="mt-1 text-xs text-quiet">Recorded ledger entries</p>
      </div>
    </section>
  );
}
