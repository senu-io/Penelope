import { useQuery } from '@tanstack/react-query';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  useReactTable,
} from '@tanstack/react-table';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Icon, type IconName } from '../../components/Icon';
import { PaginationBar } from '../../components/PaginationBar';
import { ApiError, ledgerApi } from '../../lib/api';
import {
  formatAbsoluteTime,
  formatEur,
  formatQuantity,
  formatRelativeTime,
  formatSignedDelta,
} from '../../lib/format';
import type { LedgerEntryItem, MovementType } from '../../lib/types';
import { useAuth } from '../auth/AuthContext';
import { DataIoModal } from '../data_io/DataIoModal';
import { StockAdjustmentModal } from './StockAdjustmentModal';

const PAGE_LIMIT = 25;
const columnHelper = createColumnHelper<LedgerEntryItem>();

const MOVEMENT_META: Record<MovementType, { icon: IconName; label: string; className: string }> = {
  receive: { icon: 'arrow-down-left', label: 'Receive', className: 'text-state-good' },
  dispatch: { icon: 'arrow-up-right', label: 'Dispatch', className: 'text-primary' },
  cycle_count: { icon: 'arrows-clockwise', label: 'Cycle count', className: 'text-quiet' },
  damage: { icon: 'warning', label: 'Damage', className: 'text-state-critical' },
  initial: { icon: 'package', label: 'Initial', className: 'text-quiet' },
};

function LedgerSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading stock ledger" className="space-y-2 p-4 sm:p-5">
      {[0, 1, 2, 3, 4].map((idx) => (
        <div key={idx} className="h-9 rounded-control bg-elevated" />
      ))}
    </div>
  );
}

export function LedgerPage() {
  const { permissions, clearSession } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSku = searchParams.get('sku') ?? '';

  const [sku, setSku] = useState(urlSku);
  const [movementType, setMovementType] = useState<'' | MovementType>('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [offset, setOffset] = useState(0);
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [showSkeleton, setShowSkeleton] = useState(false);

  useEffect(() => {
    if (urlSku) {
      setSku(urlSku);
      setOffset(0);
    }
  }, [urlSku]);

  const queryParams = useMemo(
    () => ({
      sku: sku.trim() || undefined,
      movement_type: movementType || undefined,
      from: fromDate ? `${fromDate}T00:00:00Z` : undefined,
      to: toDate ? `${toDate}T23:59:59Z` : undefined,
      limit: PAGE_LIMIT,
      offset,
    }),
    [sku, movementType, fromDate, toDate, offset],
  );

  const ledgerQuery = useQuery({
    queryKey: ['ledger', 'entries', queryParams],
    queryFn: () => ledgerApi.listLedger(queryParams),
    staleTime: 15_000,
  });

  useEffect(() => {
    if (ledgerQuery.error instanceof ApiError && ledgerQuery.error.status === 401) {
      clearSession();
    }
  }, [ledgerQuery.error, clearSession]);

  useEffect(() => {
    if (!ledgerQuery.isPending) {
      setShowSkeleton(false);
      return;
    }
    const timer = window.setTimeout(() => setShowSkeleton(true), 300);
    return () => window.clearTimeout(timer);
  }, [ledgerQuery.isPending]);

  const items = ledgerQuery.data?.items ?? [];
  const total = ledgerQuery.data?.total ?? 0;
  const hasActiveFilters = Boolean(sku.trim() || movementType || fromDate || toDate);

  function clearFilters() {
    setSku('');
    setMovementType('');
    setFromDate('');
    setToDate('');
    setOffset(0);
    if (searchParams.has('sku')) {
      const next = new URLSearchParams(searchParams);
      next.delete('sku');
      setSearchParams(next, { replace: true });
    }
  }

  const columns = useMemo(
    () => [
      columnHelper.accessor('created_at', {
        header: 'Timestamp',
        meta: { align: 'left' },
        cell: (info) => (
          <time
            dateTime={info.getValue()}
            title={formatAbsoluteTime(info.getValue())}
            className="font-mono text-xs tabular-nums text-quiet"
          >
            {formatRelativeTime(info.getValue())}
          </time>
        ),
      }),
      columnHelper.accessor('movement_type', {
        header: 'Type',
        meta: { align: 'left' },
        cell: (info) => {
          const meta = MOVEMENT_META[info.getValue()];
          return (
            <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${meta.className}`}>
              <Icon name={meta.icon} size={14} />
              {meta.label}
            </span>
          );
        },
      }),
      columnHelper.accessor('sku', {
        header: 'SKU',
        meta: { align: 'left' },
        cell: (info) => (
          <Link
            to={`/catalog?sku=${encodeURIComponent(info.getValue())}`}
            className="font-mono text-xs font-medium text-primary underline-offset-2 hover:underline"
          >
            {info.getValue()}
          </Link>
        ),
      }),
      columnHelper.accessor('product_name', {
        header: 'Product',
        meta: { align: 'left' },
        cell: (info) => (
          <span className="block max-w-[200px] truncate text-primary" title={info.getValue()}>
            {info.getValue()}
          </span>
        ),
      }),
      columnHelper.accessor('previous_qty', {
        header: 'Prev',
        meta: { align: 'right' },
        cell: (info) => (
          <span className="font-mono tabular-nums text-quiet">
            {formatQuantity(info.getValue())}
          </span>
        ),
      }),
      columnHelper.accessor('delta', {
        header: 'Delta',
        meta: { align: 'right' },
        cell: (info) => {
          const row = info.row.original;
          const num = Number(row.delta);
          const color =
            num > 0
              ? 'text-state-good'
              : row.movement_type === 'damage'
                ? 'text-state-critical'
                : 'text-primary';
          return (
            <span className={`font-mono font-medium tabular-nums ${color}`}>
              {formatSignedDelta(row.delta)} {row.base_unit}
            </span>
          );
        },
      }),
      columnHelper.accessor('new_qty', {
        header: 'New',
        meta: { align: 'right' },
        cell: (info) => (
          <span className="font-mono tabular-nums text-primary">
            {formatQuantity(info.getValue())}
          </span>
        ),
      }),
      columnHelper.accessor('unit_cost_eur_snapshot', {
        header: 'Unit cost',
        meta: { align: 'right' },
        cell: (info) => (
          <span className="font-mono tabular-nums text-quiet">{formatEur(info.getValue())}</span>
        ),
      }),
      columnHelper.accessor('reference_code', {
        header: 'Reference',
        meta: { align: 'left' },
        cell: (info) => (
          <span className="font-mono text-xs text-quiet">{info.getValue() || '-'}</span>
        ),
      }),
      columnHelper.accessor('reason', {
        header: 'Reason',
        meta: { align: 'left' },
        cell: (info) => (
          <span className="block max-w-[220px] truncate text-quiet" title={info.getValue()}>
            {info.getValue()}
          </span>
        ),
      }),
    ],
    [],
  );

  const table = useReactTable({
    data: items,
    columns,
    getCoreRowModel: getCoreRowModel(),
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-primary">Stock ledger</h1>
          <p className="mt-0.5 text-xs text-quiet">
            Immutable, append-only history of every inventory movement
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {permissions.can_manage && (
            <button
              type="button"
              onClick={() => setExportOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-control border border-line bg-surface px-3 py-1.5 text-xs font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
            >
              <Icon name="download-simple" size={14} />
              <span>Export</span>
            </button>
          )}
          {permissions.can_operate && (
            <button
              type="button"
              onClick={() => setAdjustOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-control bg-primary px-3.5 py-1.5 text-xs font-medium text-page hover:opacity-90 transition-opacity duration-150 motion-reduce:transition-none"
            >
              <Icon name="plus" size={14} />
              <span>Record adjustment</span>
            </button>
          )}
        </div>
      </div>

      <section
        aria-label="Ledger filters"
        className="rounded-panel border border-line bg-surface p-3.5"
      >
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-[180px] flex-1">
            <label htmlFor="ledger-sku" className="sr-only">
              Filter by SKU
            </label>
            <div className="flex items-center gap-2 rounded-control border border-line bg-page px-2.5 py-1.5 focus-within:border-palette-lead transition-colors duration-150 motion-reduce:transition-none">
              <Icon name="magnifying-glass" size={15} className="text-quiet" />
              <input
                id="ledger-sku"
                type="search"
                value={sku}
                onChange={(event) => {
                  setSku(event.target.value);
                  setOffset(0);
                }}
                placeholder="Filter by SKU"
                className="w-full min-w-0 bg-transparent font-mono text-[16px] text-primary placeholder:text-quiet focus:outline-none sm:text-sm"
              />
            </div>
          </div>

          <select
            aria-label="Filter by movement type"
            value={movementType}
            onChange={(event) => {
              setMovementType(event.target.value as '' | MovementType);
              setOffset(0);
            }}
            className="rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary sm:text-sm"
          >
            <option value="">All movement types</option>
            <option value="initial">Initial</option>
            <option value="receive">Receive</option>
            <option value="dispatch">Dispatch</option>
            <option value="cycle_count">Cycle count</option>
            <option value="damage">Damage</option>
          </select>

          <input
            type="date"
            aria-label="From date"
            value={fromDate}
            onChange={(event) => {
              setFromDate(event.target.value);
              setOffset(0);
            }}
            className="rounded-control border border-line bg-page px-2.5 py-1.5 font-mono text-[16px] text-primary sm:text-sm"
          />

          <input
            type="date"
            aria-label="To date"
            value={toDate}
            onChange={(event) => {
              setToDate(event.target.value);
              setOffset(0);
            }}
            className="rounded-control border border-line bg-page px-2.5 py-1.5 font-mono text-[16px] text-primary sm:text-sm"
          />

          {hasActiveFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="text-xs font-medium text-primary underline-offset-2 hover:underline"
            >
              Clear filters
            </button>
          )}
        </div>
      </section>

      <section
        aria-label="Stock ledger table"
        className="rounded-panel border border-line bg-surface"
      >
        {ledgerQuery.isPending && showSkeleton ? (
          <LedgerSkeleton />
        ) : ledgerQuery.isError && !ledgerQuery.data ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 p-5">
            <div className="flex items-start gap-2.5">
              <Icon name="warning-octagon" size={18} className="mt-0.5 text-state-critical" />
              <div>
                <p className="text-sm font-semibold text-primary">Unable to load stock ledger</p>
                <p className="mt-0.5 text-xs text-quiet">
                  {ledgerQuery.error instanceof Error
                    ? ledgerQuery.error.message
                    : 'Request failed.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void ledgerQuery.refetch()}
              className="rounded-control border border-line bg-page px-3 py-1.5 text-xs font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
            >
              Retry
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 p-6 text-sm">
            {hasActiveFilters ? (
              <>
                <p className="text-quiet">
                  No ledger movements matched{' '}
                  {sku.trim() ? (
                    <span className="font-mono text-primary">&quot;{sku.trim()}&quot;</span>
                  ) : (
                    'the active filters'
                  )}
                  .
                </p>
                <button
                  type="button"
                  onClick={clearFilters}
                  className="rounded-control border border-line bg-page px-3 py-1.5 text-xs font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
                >
                  Clear filters
                </button>
              </>
            ) : (
              <p className="text-quiet">No stock movements recorded yet.</p>
            )}
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  {table.getHeaderGroups().map((group) => (
                    <tr key={group.id} className="border-b border-line bg-page">
                      {group.headers.map((header) => {
                        const align =
                          (header.column.columnDef.meta as { align?: 'left' | 'right' } | undefined)
                            ?.align ?? 'left';
                        return (
                          <th
                            key={header.id}
                            scope="col"
                            className={`whitespace-nowrap px-4 py-2.5 text-xs font-medium text-quiet ${
                              align === 'right' ? 'text-right' : 'text-left'
                            }`}
                          >
                            {header.isPlaceholder
                              ? null
                              : flexRender(header.column.columnDef.header, header.getContext())}
                          </th>
                        );
                      })}
                    </tr>
                  ))}
                </thead>
                <tbody className="divide-y divide-line">
                  {table.getRowModel().rows.map((row) => (
                    <tr
                      key={row.id}
                      className="hover:bg-elevated/60 transition-colors duration-150 motion-reduce:transition-none"
                    >
                      {row.getVisibleCells().map((cell) => {
                        const align =
                          (cell.column.columnDef.meta as { align?: 'left' | 'right' } | undefined)
                            ?.align ?? 'left';
                        return (
                          <td
                            key={cell.id}
                            className={`whitespace-nowrap px-4 py-2.5 ${
                              align === 'right' ? 'text-right' : 'text-left'
                            }`}
                          >
                            {flexRender(cell.column.columnDef.cell, cell.getContext())}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <PaginationBar
              total={total}
              limit={PAGE_LIMIT}
              offset={offset}
              onOffsetChange={setOffset}
              disabled={ledgerQuery.isFetching}
            />
          </>
        )}
      </section>

      <StockAdjustmentModal open={adjustOpen} onClose={() => setAdjustOpen(false)} />

      <DataIoModal
        open={exportOpen}
        defaultTab="export"
        defaultExportTarget="ledger"
        onClose={() => setExportOpen(false)}
      />
    </div>
  );
}
