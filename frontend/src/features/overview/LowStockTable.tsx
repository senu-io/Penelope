import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  useReactTable,
  type FilterFn,
} from '@tanstack/react-table';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../../components/Icon';
import { formatQuantity } from '../../lib/format';
import type { LowStockItem } from '../../lib/types';

interface LowStockTableProps {
  items: LowStockItem[];
}

const columnHelper = createColumnHelper<LowStockItem>();

const lowStockGlobalFilter: FilterFn<LowStockItem> = (row, _columnId, filterValue) => {
  const q = String(filterValue ?? '')
    .trim()
    .toLowerCase();
  if (!q) return true;
  const item = row.original;
  return (
    item.sku.toLowerCase().includes(q) ||
    item.name.toLowerCase().includes(q) ||
    item.category_name.toLowerCase().includes(q) ||
    item.bin_location.toLowerCase().includes(q)
  );
};

export function LowStockTable({ items }: LowStockTableProps) {
  const [globalFilter, setGlobalFilter] = useState('');

  const columns = useMemo(
    () => [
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
      columnHelper.accessor('name', {
        header: 'Product',
        meta: { align: 'left' },
        cell: (info) => {
          const full = info.getValue();
          const display = full.length > 80 ? `${full.slice(0, 79)}...` : full;
          return (
            <span className="block max-w-[240px] truncate text-primary" title={full}>
              {display}
            </span>
          );
        },
      }),
      columnHelper.accessor('category_name', {
        header: 'Category',
        meta: { align: 'left' },
        cell: (info) => <span className="text-quiet">{info.getValue()}</span>,
      }),
      columnHelper.accessor('bin_location', {
        header: 'Bin',
        meta: { align: 'left' },
        cell: (info) => (
          <span className="font-mono text-xs text-quiet">{info.getValue() || 'Unassigned'}</span>
        ),
      }),
      columnHelper.accessor('quantity_on_hand', {
        header: 'On hand',
        meta: { align: 'right' },
        cell: (info) => (
          <span className="font-mono tabular-nums text-primary">
            {formatQuantity(info.getValue())} {info.row.original.base_unit}
          </span>
        ),
      }),
      columnHelper.accessor('reorder_point', {
        header: 'Reorder',
        meta: { align: 'right' },
        cell: (info) => (
          <span className="font-mono tabular-nums text-quiet">
            {formatQuantity(info.getValue())}
          </span>
        ),
      }),
      columnHelper.accessor('deficit', {
        header: 'Deficit',
        meta: { align: 'right' },
        cell: (info) => (
          <span className="font-mono font-medium tabular-nums text-primary">
            {formatQuantity(info.getValue())}
          </span>
        ),
      }),
      columnHelper.display({
        id: 'status',
        header: 'Status',
        meta: { align: 'left' },
        cell: (info) => {
          const onHand = Number(info.row.original.quantity_on_hand);
          const isOut = Number.isFinite(onHand) && onHand <= 0;
          return isOut ? (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-state-critical">
              <Icon name="warning-octagon" size={14} />
              Out of stock
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-state-warning">
              <Icon name="warning" size={14} />
              Low stock
            </span>
          );
        },
      }),
    ],
    [],
  );

  const table = useReactTable({
    data: items,
    columns,
    state: { globalFilter },
    onGlobalFilterChange: setGlobalFilter,
    globalFilterFn: lowStockGlobalFilter,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
  });

  const rows = table.getRowModel().rows;
  const trimmedFilter = globalFilter.trim();

  return (
    <section
      aria-label="Low-stock triage"
      className="rounded-panel border border-line bg-surface"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3.5 sm:px-5">
        <div>
          <h2 className="text-base font-semibold text-primary">Low-stock triage</h2>
          <p className="mt-0.5 text-xs text-quiet">
            {items.length} {items.length === 1 ? 'item' : 'items'} below reorder point
          </p>
        </div>

        {items.length > 0 && (
          <div className="relative w-full sm:w-72">
            <label htmlFor="low-stock-search" className="sr-only">
              Filter low-stock items
            </label>
            <div className="flex items-center gap-2 rounded-control border border-line bg-page px-2.5 py-1.5 focus-within:border-palette-lead transition-colors duration-150 motion-reduce:transition-none">
              <Icon name="magnifying-glass" size={15} className="text-quiet" />
              <input
                id="low-stock-search"
                type="search"
                value={globalFilter}
                onChange={(event) => setGlobalFilter(event.target.value)}
                placeholder="Filter by SKU, product, category, or bin"
                className="w-full min-w-0 bg-transparent text-[16px] text-primary placeholder:text-quiet focus:outline-none sm:text-sm"
              />
            </div>
          </div>
        )}
      </div>

      {items.length === 0 ? (
        <div className="flex items-center gap-2 px-4 py-6 text-sm text-quiet sm:px-5">
          <Icon name="check-circle" size={16} className="text-state-good" />
          <p>All active SKUs are above their reorder point.</p>
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-6 text-sm sm:px-5">
          <p className="text-quiet">
            No low-stock items matched{' '}
            <span className="font-mono text-primary">&quot;{trimmedFilter}&quot;</span>.
          </p>
          <button
            type="button"
            onClick={() => setGlobalFilter('')}
            className="rounded-control border border-line bg-page px-3 py-1.5 text-xs font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
          >
            Clear filters
          </button>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              {table.getHeaderGroups().map((headerGroup) => (
                <tr key={headerGroup.id} className="border-b border-line bg-page">
                  {headerGroup.headers.map((header) => {
                    const align =
                      (header.column.columnDef.meta as { align?: 'left' | 'right' } | undefined)
                        ?.align ?? 'left';
                    return (
                      <th
                        key={header.id}
                        scope="col"
                        className={`whitespace-nowrap px-4 py-2.5 text-xs font-medium text-quiet sm:px-5 ${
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
              {rows.map((row) => (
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
                        className={`whitespace-nowrap px-4 py-2.5 sm:px-5 ${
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
      )}
    </section>
  );
}
