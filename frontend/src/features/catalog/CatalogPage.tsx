import { useQuery } from '@tanstack/react-query';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  useReactTable,
} from '@tanstack/react-table';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Icon } from '../../components/Icon';
import { PaginationBar } from '../../components/PaginationBar';
import { ApiError, catalogApi } from '../../lib/api';
import { formatEur, formatQuantity } from '../../lib/format';
import type { ProductResponse, ProductSortBy, SortDir } from '../../lib/types';
import { useAuth } from '../auth/AuthContext';
import { DataIoModal } from '../data_io/DataIoModal';
import { StockAdjustmentModal } from '../ledger/StockAdjustmentModal';
import { CategoryManagerModal } from './CategoryManagerModal';
import { LabelPrintModal } from './LabelPrintModal';
import { ProductDrawer } from './ProductDrawer';

const PAGE_LIMIT = 25;
const columnHelper = createColumnHelper<ProductResponse>();

type SortOption =
  | 'sku:asc'
  | 'name:asc'
  | 'quantity_on_hand:asc'
  | 'line_valuation_eur:desc'
  | 'updated_at:desc';

function parseSort(value: SortOption): { sort_by: ProductSortBy; sort_dir: SortDir } {
  const [sort_by, sort_dir] = value.split(':') as [ProductSortBy, SortDir];
  return { sort_by, sort_dir };
}

function CatalogSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading catalog" className="space-y-2 p-4 sm:p-5">
      {[0, 1, 2, 3, 4].map((idx) => (
        <div key={idx} className="h-9 rounded-control bg-elevated" />
      ))}
    </div>
  );
}

export function CatalogPage() {
  const { permissions, clearSession } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSku = searchParams.get('sku') ?? '';

  const [search, setSearch] = useState(urlSku);
  const [categoryId, setCategoryId] = useState('');
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [sortOption, setSortOption] = useState<SortOption>('sku:asc');
  const [offset, setOffset] = useState(0);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<ProductResponse | null>(null);
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [dataIoOpen, setDataIoOpen] = useState(false);
  const [labelProduct, setLabelProduct] = useState<ProductResponse | null>(null);
  const [adjustProduct, setAdjustProduct] = useState<ProductResponse | null>(null);
  const [showSkeleton, setShowSkeleton] = useState(false);

  useEffect(() => {
    if (urlSku) {
      setSearch(urlSku);
      setOffset(0);
    }
  }, [urlSku]);

  const { sort_by, sort_dir } = parseSort(sortOption);

  const queryParams = useMemo(
    () => ({
      search: search.trim() || undefined,
      category_id: categoryId || undefined,
      low_stock_only: lowStockOnly,
      include_archived: includeArchived,
      sort_by,
      sort_dir,
      limit: PAGE_LIMIT,
      offset,
    }),
    [search, categoryId, lowStockOnly, includeArchived, sort_by, sort_dir, offset],
  );

  const categoriesQuery = useQuery({
    queryKey: ['catalog', 'categories'],
    queryFn: catalogApi.listCategories,
    staleTime: 30_000,
  });

  const productsQuery = useQuery({
    queryKey: ['catalog', 'products', queryParams],
    queryFn: () => catalogApi.listProducts(queryParams),
    staleTime: 15_000,
  });

  useEffect(() => {
    const err = productsQuery.error ?? categoriesQuery.error;
    if (err instanceof ApiError && err.status === 401) {
      clearSession();
    }
  }, [productsQuery.error, categoriesQuery.error, clearSession]);

  useEffect(() => {
    if (!productsQuery.isPending) {
      setShowSkeleton(false);
      return;
    }
    const timer = window.setTimeout(() => setShowSkeleton(true), 300);
    return () => window.clearTimeout(timer);
  }, [productsQuery.isPending]);

  const categories = categoriesQuery.data?.items ?? [];
  const categoryNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const cat of categories) {
      map.set(cat.id, cat.name);
    }
    return map;
  }, [categories]);

  const items = productsQuery.data?.items ?? [];
  const total = productsQuery.data?.total ?? 0;

  const hasActiveFilters = Boolean(
    search.trim() || categoryId || lowStockOnly || includeArchived,
  );

  function clearFilters() {
    setSearch('');
    setCategoryId('');
    setLowStockOnly(false);
    setIncludeArchived(false);
    setOffset(0);
    if (searchParams.has('sku')) {
      const next = new URLSearchParams(searchParams);
      next.delete('sku');
      setSearchParams(next, { replace: true });
    }
  }

  function openCreateDrawer() {
    setEditingProduct(null);
    setDrawerOpen(true);
  }

  function openEditDrawer(product: ProductResponse) {
    setEditingProduct(product);
    setDrawerOpen(true);
  }

  const columns = useMemo(
    () => [
      columnHelper.accessor('sku', {
        header: 'SKU',
        meta: { align: 'left' },
        cell: (info) => {
          const row = info.row.original;
          return (
            <div>
              <span className="font-mono text-xs font-semibold text-primary">{row.sku}</span>
              {row.barcode && (
                <span className="block font-mono text-[11px] text-quiet">{row.barcode}</span>
              )}
            </div>
          );
        },
      }),
      columnHelper.accessor('name', {
        header: 'Product',
        meta: { align: 'left' },
        cell: (info) => {
          const row = info.row.original;
          const display = row.name.length > 64 ? `${row.name.slice(0, 63)}...` : row.name;
          return (
            <div className="flex items-center gap-1.5">
              <span className="block max-w-[220px] truncate text-primary" title={row.name}>
                {display}
              </span>
              {row.has_encrypted_notes && permissions.can_view_confidential_notes && (
                <Icon
                  name="lock-key"
                  size={13}
                  className="text-quiet"
                  label="Has encrypted notes"
                />
              )}
            </div>
          );
        },
      }),
      columnHelper.accessor('category_id', {
        header: 'Category',
        meta: { align: 'left' },
        cell: (info) => (
          <span className="text-quiet">{categoryNameById.get(info.getValue()) ?? 'Unknown'}</span>
        ),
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
        cell: (info) => {
          const row = info.row.original;
          return (
            <span className="font-mono tabular-nums text-primary">
              {formatQuantity(row.quantity_on_hand, row.allow_fractional)} {row.base_unit}
            </span>
          );
        },
      }),
      columnHelper.accessor('reorder_point', {
        header: 'Reorder',
        meta: { align: 'right' },
        cell: (info) => (
          <span className="font-mono tabular-nums text-quiet">
            {formatQuantity(info.getValue(), info.row.original.allow_fractional)}
          </span>
        ),
      }),
      columnHelper.accessor('unit_cost_eur', {
        header: 'Unit cost',
        meta: { align: 'right' },
        cell: (info) => (
          <span className="font-mono tabular-nums text-quiet">{formatEur(info.getValue())}</span>
        ),
      }),
      columnHelper.accessor('unit_price_eur', {
        header: 'Unit price',
        meta: { align: 'right' },
        cell: (info) => (
          <span className="font-mono tabular-nums text-quiet">{formatEur(info.getValue())}</span>
        ),
      }),
      columnHelper.accessor('line_valuation_eur', {
        header: 'Valuation',
        meta: { align: 'right' },
        cell: (info) => (
          <span className="font-mono font-medium tabular-nums text-primary">
            {formatEur(info.getValue())}
          </span>
        ),
      }),
      columnHelper.display({
        id: 'status',
        header: 'Status',
        meta: { align: 'left' },
        cell: (info) => {
          const row = info.row.original;
          if (row.is_archived) {
            return (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-quiet">
                <Icon name="info" size={14} />
                Archived
              </span>
            );
          }
          const onHand = Number(row.quantity_on_hand);
          const reorder = Number(row.reorder_point);
          if (Number.isFinite(onHand) && onHand <= 0) {
            return (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-state-critical">
                <Icon name="warning-octagon" size={14} />
                Out of stock
              </span>
            );
          }
          if (Number.isFinite(onHand) && Number.isFinite(reorder) && onHand <= reorder) {
            return (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-state-warning">
                <Icon name="warning" size={14} />
                Low stock
              </span>
            );
          }
          return (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-state-good">
              <Icon name="check-circle" size={14} />
              In stock
            </span>
          );
        },
      }),
      columnHelper.display({
        id: 'actions',
        header: 'Actions',
        meta: { align: 'right' },
        cell: (info) => {
          const row = info.row.original;
          return (
            <div className="inline-flex items-center justify-end gap-1.5">
              {permissions.can_operate && !row.is_archived && (
                <button
                  type="button"
                  onClick={() => setAdjustProduct(row)}
                  className="inline-flex items-center gap-1 rounded-control border border-line bg-page px-2 py-1 text-xs font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
                >
                  <Icon name="arrows-left-right" size={13} />
                  <span>Adjust</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setLabelProduct(row)}
                className="inline-flex items-center gap-1 rounded-control border border-line bg-page px-2 py-1 text-xs font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
              >
                <Icon name="printer" size={13} />
                <span>Label</span>
              </button>
              <Link
                to={`/ledger?sku=${encodeURIComponent(row.sku)}`}
                className="inline-flex items-center gap-1 rounded-control border border-line bg-page px-2 py-1 text-xs font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
              >
                <span>Ledger</span>
              </Link>
              {permissions.can_manage && (
                <button
                  type="button"
                  onClick={() => openEditDrawer(row)}
                  className="inline-flex items-center gap-1 rounded-control border border-line bg-page px-2 py-1 text-xs font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
                >
                  <Icon name="pencil-simple" size={13} />
                  <span>Edit</span>
                </button>
              )}
            </div>
          );
        },
      }),
    ],
    [
      categoryNameById,
      permissions.can_manage,
      permissions.can_operate,
      permissions.can_view_confidential_notes,
    ],
  );

  const table = useReactTable({
    data: items,
    columns,
    getCoreRowModel: getCoreRowModel(),
  });

  return (
    <div className="space-y-5">
      <div className="app-chrome flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-primary">Catalog</h1>
          <p className="mt-0.5 text-xs text-quiet">
            SKU master list, MWA cost basis, bin locations, and printable barcode labels
          </p>
        </div>

        {permissions.can_manage && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setDataIoOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-control border border-line bg-surface px-3 py-1.5 text-xs font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
            >
              <Icon name="upload-simple" size={14} />
              <span>Import / Export</span>
            </button>
            <button
              type="button"
              onClick={() => setCategoriesOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-control border border-line bg-surface px-3 py-1.5 text-xs font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
            >
              <Icon name="list-bullets" size={14} />
              <span>Categories</span>
            </button>
            <button
              type="button"
              onClick={openCreateDrawer}
              className="inline-flex items-center gap-1.5 rounded-control bg-primary px-3.5 py-1.5 text-xs font-medium text-page hover:opacity-90 transition-opacity duration-150 motion-reduce:transition-none"
            >
              <Icon name="plus" size={14} />
              <span>New product</span>
            </button>
          </div>
        )}
      </div>

      <section
        aria-label="Catalog filters"
        className="app-chrome rounded-panel border border-line bg-surface p-3.5"
      >
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-[220px] flex-1">
            <label htmlFor="catalog-search" className="sr-only">
              Filter catalog
            </label>
            <div className="flex items-center gap-2 rounded-control border border-line bg-page px-2.5 py-1.5 focus-within:border-palette-lead transition-colors duration-150 motion-reduce:transition-none">
              <Icon name="magnifying-glass" size={15} className="text-quiet" />
              <input
                id="catalog-search"
                type="search"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setOffset(0);
                }}
                placeholder="Search by SKU, barcode, name, or bin"
                className="w-full min-w-0 bg-transparent text-[16px] text-primary placeholder:text-quiet focus:outline-none sm:text-sm"
              />
            </div>
          </div>

          <select
            aria-label="Filter by category"
            value={categoryId}
            onChange={(event) => {
              setCategoryId(event.target.value);
              setOffset(0);
            }}
            className="rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary sm:text-sm"
          >
            <option value="">All categories</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Sort products"
            value={sortOption}
            onChange={(event) => {
              setSortOption(event.target.value as SortOption);
              setOffset(0);
            }}
            className="rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary sm:text-sm"
          >
            <option value="sku:asc">Sort: SKU (A-Z)</option>
            <option value="name:asc">Sort: Name (A-Z)</option>
            <option value="quantity_on_hand:asc">Sort: On hand (Low-High)</option>
            <option value="line_valuation_eur:desc">Sort: Valuation (High-Low)</option>
            <option value="updated_at:desc">Sort: Updated (Newest)</option>
          </select>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4 text-xs text-primary">
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={lowStockOnly}
                onChange={(event) => {
                  setLowStockOnly(event.target.checked);
                  setOffset(0);
                }}
                className="h-4 w-4 rounded border-line"
              />
              <span>Low stock only</span>
            </label>
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={includeArchived}
                onChange={(event) => {
                  setIncludeArchived(event.target.checked);
                  setOffset(0);
                }}
                className="h-4 w-4 rounded border-line"
              />
              <span>Show archived</span>
            </label>
          </div>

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
        aria-label="Product catalog table"
        className="app-chrome rounded-panel border border-line bg-surface"
      >
        {productsQuery.isPending && showSkeleton ? (
          <CatalogSkeleton />
        ) : productsQuery.isError && !productsQuery.data ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 p-5">
            <div className="flex items-start gap-2.5">
              <Icon name="warning-octagon" size={18} className="mt-0.5 text-state-critical" />
              <div>
                <p className="text-sm font-semibold text-primary">Unable to load catalog</p>
                <p className="mt-0.5 text-xs text-quiet">
                  {productsQuery.error instanceof Error
                    ? productsQuery.error.message
                    : 'Request failed.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void productsQuery.refetch()}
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
                  No products matched{' '}
                  {search.trim() ? (
                    <span className="font-mono text-primary">&quot;{search.trim()}&quot;</span>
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
              <>
                <p className="text-quiet">No products in the catalog yet.</p>
                {permissions.can_manage && (
                  <button
                    type="button"
                    onClick={openCreateDrawer}
                    className="rounded-control bg-primary px-3.5 py-1.5 text-xs font-medium text-page hover:opacity-90 transition-opacity duration-150 motion-reduce:transition-none"
                  >
                    New product
                  </button>
                )}
              </>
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
              disabled={productsQuery.isFetching}
            />
          </>
        )}
      </section>

      <ProductDrawer
        open={drawerOpen}
        product={editingProduct}
        categories={categories}
        onClose={() => setDrawerOpen(false)}
      />

      <CategoryManagerModal
        open={categoriesOpen}
        categories={categories}
        onClose={() => setCategoriesOpen(false)}
      />

      <LabelPrintModal product={labelProduct} onClose={() => setLabelProduct(null)} />

      <StockAdjustmentModal
        open={Boolean(adjustProduct)}
        product={adjustProduct}
        onClose={() => setAdjustProduct(null)}
      />

      <DataIoModal
        open={dataIoOpen}
        defaultTab="import"
        defaultExportTarget="products"
        onClose={() => setDataIoOpen(false)}
      />
    </div>
  );
}
