import { useMemo, useState } from 'react';
import { formatEur, formatQuantity } from '../../lib/format';
import type { CategoryValuationItem } from '../../lib/types';

type ChartMetric = 'valuation' | 'skus';

interface CategoryValuationChartProps {
  items: CategoryValuationItem[];
}

function computeNiceMax(rawMax: number): number {
  if (!Number.isFinite(rawMax) || rawMax <= 0) {
    return 10;
  }
  const exp = Math.floor(Math.log10(rawMax));
  const base = Math.pow(10, exp);
  const ratio = rawMax / base;
  if (ratio <= 1) return base;
  if (ratio <= 2) return 2 * base;
  if (ratio <= 5) return 5 * base;
  return 10 * base;
}

function formatAxisTick(value: number, metric: ChartMetric): string {
  if (metric === 'skus') {
    return formatQuantity(Math.round(value), false);
  }
  if (value >= 1_000_000) {
    return `€${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (value >= 1_000) {
    return `€${(value / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  }
  return `€${Math.round(value)}`;
}

export function CategoryValuationChart({ items }: CategoryValuationChartProps) {
  const [metric, setMetric] = useState<ChartMetric>('valuation');
  const [activeId, setActiveId] = useState<string | null>(null);

  const sorted = useMemo(() => {
    const copy = [...items];
    copy.sort((a, b) => {
      if (metric === 'valuation') {
        return Number(b.valuation_eur) - Number(a.valuation_eur);
      }
      return b.active_sku_count - a.active_sku_count;
    });
    return copy;
  }, [items, metric]);

  const maxRaw = useMemo(() => {
    return sorted.reduce((acc, item) => {
      const val = metric === 'valuation' ? Number(item.valuation_eur) : item.active_sku_count;
      return Number.isFinite(val) && val > acc ? val : acc;
    }, 0);
  }, [sorted, metric]);

  const niceMax = computeNiceMax(maxRaw);
  const ticks = [niceMax, (niceMax * 2) / 3, niceMax / 3, 0];

  const selected = sorted.find((item) => item.category_id === activeId) ?? sorted[0] ?? null;

  return (
    <section
      aria-label="Stock valuation by category"
      className="rounded-panel bg-palette-lead p-5 text-white sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-white">Stock valuation by category</h2>
          <p className="mt-0.5 text-xs text-white/80">
            {metric === 'valuation'
              ? 'Total inventory cost basis per category'
              : 'Active tracked SKUs per category'}
          </p>
        </div>

        <div
          role="group"
          aria-label="Chart metric"
          className="inline-flex rounded-control border border-white/25 p-0.5 text-xs"
        >
          <button
            type="button"
            aria-pressed={metric === 'valuation'}
            onClick={() => setMetric('valuation')}
            className={`rounded-control px-2.5 py-1 transition-colors duration-150 motion-reduce:transition-none ${
              metric === 'valuation'
                ? 'bg-white font-semibold text-[#111111]'
                : 'font-medium text-white/90 hover:bg-white/15'
            }`}
          >
            Valuation (EUR)
          </button>
          <button
            type="button"
            aria-pressed={metric === 'skus'}
            onClick={() => setMetric('skus')}
            className={`rounded-control px-2.5 py-1 transition-colors duration-150 motion-reduce:transition-none ${
              metric === 'skus'
                ? 'bg-white font-semibold text-[#111111]'
                : 'font-medium text-white/90 hover:bg-white/15'
            }`}
          >
            Active SKUs
          </button>
        </div>
      </div>

      {selected ? (
        <>
          <div
            aria-live="polite"
            className="mt-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-y border-white/20 py-2.5 text-xs"
          >
            <div className="flex items-baseline gap-2">
              <span className="font-medium text-white">{selected.category_name}</span>
              <span className="font-mono text-white/80">{selected.category_code}</span>
            </div>
            <div className="flex items-baseline gap-4 font-mono tabular-nums">
              <span className="font-semibold text-white">{formatEur(selected.valuation_eur)}</span>
              <span className="text-white/85">
                {formatQuantity(selected.active_sku_count, false)} active SKUs
              </span>
            </div>
          </div>

          <div className="mt-5 flex gap-3">
            <div
              aria-hidden="true"
              className="flex h-48 shrink-0 flex-col justify-between pb-6 text-right font-mono text-xs tabular-nums text-white/80"
            >
              {ticks.map((tick, idx) => (
                <span key={idx}>{formatAxisTick(tick, metric)}</span>
              ))}
            </div>

            <div className="relative flex-1 overflow-x-auto">
              <div className="relative min-w-[260px]">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 top-0 flex h-48 flex-col justify-between pb-6"
                >
                  {ticks.map((_, idx) => (
                    <div key={idx} className="border-t border-white/20" />
                  ))}
                </div>

                <div className="relative flex h-48 items-end gap-3 pt-1">
                  {sorted.map((item) => {
                    const value =
                      metric === 'valuation' ? Number(item.valuation_eur) : item.active_sku_count;
                    const safeValue = Number.isFinite(value) && value > 0 ? value : 0;
                    const pct = niceMax > 0 ? Math.min(100, (safeValue / niceMax) * 100) : 0;
                    const isSelected = selected.category_id === item.category_id;

                    return (
                      <div
                        key={item.category_id}
                        className="flex h-full min-w-[56px] flex-1 flex-col justify-end"
                      >
                        <button
                          type="button"
                          onMouseEnter={() => setActiveId(item.category_id)}
                          onFocus={() => setActiveId(item.category_id)}
                          onClick={() => setActiveId(item.category_id)}
                          aria-label={`${item.category_name}: ${formatEur(item.valuation_eur)}, ${item.active_sku_count} active SKUs`}
                          className="group flex h-full w-full flex-col justify-end rounded-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                        >
                          <div className="flex h-[164px] w-full items-end">
                            <div
                              style={{
                                height: `${pct}%`,
                                minHeight: safeValue > 0 ? '4px' : '0px',
                              }}
                              className={`w-full rounded-none ${
                                isSelected ? 'bg-palette-pop' : 'bg-white'
                              }`}
                            >
                              {isSelected && safeValue > 0 && (
                                <div className="h-[3px] w-full bg-palette-support" />
                              )}
                            </div>
                          </div>
                          <span
                            className="mt-2 block w-full truncate text-center text-xs text-white/90"
                            title={item.category_name}
                          >
                            {item.category_name}
                          </span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </>
      ) : (
        <p className="mt-4 text-sm text-white/85">No categorized stock recorded yet.</p>
      )}
    </section>
  );
}
