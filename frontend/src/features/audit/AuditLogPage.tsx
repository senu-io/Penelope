import { useQuery } from '@tanstack/react-query';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { Icon } from '../../components/Icon';
import { PaginationBar } from '../../components/PaginationBar';
import { ApiError, auditApi } from '../../lib/api';
import { formatAbsoluteTime, formatRelativeTime } from '../../lib/format';
import type { AuditEntityType } from '../../lib/types';
import { useAuth } from '../auth/AuthContext';
import { DataIoModal } from '../data_io/DataIoModal';

const PAGE_LIMIT = 25;

const ALL_ENTITIES: readonly { value: AuditEntityType; label: string }[] = [
  { value: 'auth', label: 'Auth' },
  { value: 'user', label: 'Users' },
  { value: 'api_key', label: 'API keys' },
  { value: 'category', label: 'Categories' },
  { value: 'product', label: 'Products' },
  { value: 'stock_ledger', label: 'Stock ledger' },
  { value: 'data_io', label: 'Data exchange' },
  { value: 'system', label: 'System' },
];

const OPERATIONAL_ENTITIES: readonly { value: AuditEntityType; label: string }[] = [
  { value: 'category', label: 'Categories' },
  { value: 'product', label: 'Products' },
  { value: 'stock_ledger', label: 'Stock ledger' },
  { value: 'data_io', label: 'Data exchange' },
];

function AuditSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading audit log" className="space-y-2 p-4 sm:p-5">
      {[0, 1, 2, 3, 4].map((idx) => (
        <div key={idx} className="h-9 rounded-control bg-elevated" />
      ))}
    </div>
  );
}

export function AuditLogPage() {
  const { permissions, clearSession } = useAuth();
  const [entityType, setEntityType] = useState('');
  const [action, setAction] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [offset, setOffset] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [showSkeleton, setShowSkeleton] = useState(false);

  const entityOptions = permissions.is_admin ? ALL_ENTITIES : OPERATIONAL_ENTITIES;

  const queryParams = useMemo(
    () => ({
      entity_type: entityType || undefined,
      action: action.trim() || undefined,
      from: fromDate ? `${fromDate}T00:00:00Z` : undefined,
      to: toDate ? `${toDate}T23:59:59Z` : undefined,
      limit: PAGE_LIMIT,
      offset,
    }),
    [entityType, action, fromDate, toDate, offset],
  );

  const auditQuery = useQuery({
    queryKey: ['audit', 'logs', queryParams],
    queryFn: () => auditApi.listLogs(queryParams),
    staleTime: 15_000,
  });

  useEffect(() => {
    if (auditQuery.error instanceof ApiError && auditQuery.error.status === 401) {
      clearSession();
    }
  }, [auditQuery.error, clearSession]);

  useEffect(() => {
    if (!auditQuery.isPending) {
      setShowSkeleton(false);
      return;
    }
    const timer = window.setTimeout(() => setShowSkeleton(true), 300);
    return () => window.clearTimeout(timer);
  }, [auditQuery.isPending]);

  const items = auditQuery.data?.items ?? [];
  const total = auditQuery.data?.total ?? 0;
  const hasActiveFilters = Boolean(entityType || action.trim() || fromDate || toDate);

  function clearFilters() {
    setEntityType('');
    setAction('');
    setFromDate('');
    setToDate('');
    setOffset(0);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-primary">Audit log</h1>
          <p className="mt-0.5 text-xs text-quiet">
            {permissions.is_admin
              ? 'Full security and operational audit trail'
              : 'Operational inventory audit trail (categories, products, ledger, and data exchange)'}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setExportOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-control border border-line bg-surface px-3 py-1.5 text-xs font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
        >
          <Icon name="download-simple" size={14} />
          <span>Export</span>
        </button>
      </div>

      <section
        aria-label="Audit filters"
        className="rounded-panel border border-line bg-surface p-3.5"
      >
        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label="Filter by entity"
            value={entityType}
            onChange={(event) => {
              setEntityType(event.target.value);
              setOffset(0);
            }}
            className="rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary sm:text-sm"
          >
            <option value="">All visible entities</option>
            {entityOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <div className="min-w-[200px] flex-1">
            <label htmlFor="audit-action" className="sr-only">
              Filter by action
            </label>
            <div className="flex items-center gap-2 rounded-control border border-line bg-page px-2.5 py-1.5 focus-within:border-palette-lead transition-colors duration-150 motion-reduce:transition-none">
              <Icon name="magnifying-glass" size={15} className="text-quiet" />
              <input
                id="audit-action"
                type="search"
                value={action}
                onChange={(event) => {
                  setAction(event.target.value);
                  setOffset(0);
                }}
                placeholder="Filter by action (e.g. product.update)"
                className="w-full min-w-0 bg-transparent font-mono text-[16px] text-primary placeholder:text-quiet focus:outline-none sm:text-sm"
              />
            </div>
          </div>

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
        aria-label="Audit events table"
        className="rounded-panel border border-line bg-surface"
      >
        {auditQuery.isPending && showSkeleton ? (
          <AuditSkeleton />
        ) : auditQuery.isError && !auditQuery.data ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 p-5">
            <div className="flex items-start gap-2.5">
              <Icon name="warning-octagon" size={18} className="mt-0.5 text-state-critical" />
              <div>
                <p className="text-sm font-semibold text-primary">Unable to load audit log</p>
                <p className="mt-0.5 text-xs text-quiet">
                  {auditQuery.error instanceof Error ? auditQuery.error.message : 'Request failed.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void auditQuery.refetch()}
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
                  No audit events matched{' '}
                  {action.trim() ? (
                    <span className="font-mono text-primary">&quot;{action.trim()}&quot;</span>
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
              <p className="text-quiet">No audit events recorded yet.</p>
            )}
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-line bg-page">
                    <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-xs font-medium text-quiet">
                      Timestamp
                    </th>
                    <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-xs font-medium text-quiet">
                      Actor
                    </th>
                    <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-xs font-medium text-quiet">
                      Entity
                    </th>
                    <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-xs font-medium text-quiet">
                      Action
                    </th>
                    <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-xs font-medium text-quiet">
                      Entity ID
                    </th>
                    <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-xs font-medium text-quiet">
                      IP
                    </th>
                    <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right text-xs font-medium text-quiet">
                      Details
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {items.map((entry) => {
                    const isExpanded = expandedId === entry.id;
                    return (
                      <Fragment key={entry.id}>
                        <tr className="hover:bg-elevated/60 transition-colors duration-150 motion-reduce:transition-none">
                          <td className="whitespace-nowrap px-4 py-2.5">
                            <time
                              dateTime={entry.created_at}
                              title={formatAbsoluteTime(entry.created_at)}
                              className="font-mono text-xs tabular-nums text-quiet"
                            >
                              {formatRelativeTime(entry.created_at)}
                            </time>
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-xs text-primary">
                            {entry.actor_label}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs text-quiet">
                            {entry.entity_type}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs font-medium text-primary">
                            {entry.action}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs text-quiet">
                            <span className="block max-w-[140px] truncate" title={entry.entity_id ?? ''}>
                              {entry.entity_id || '-'}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs text-quiet">
                            {entry.ip_address || '-'}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-right">
                            <button
                              type="button"
                              aria-expanded={isExpanded}
                              onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                              className="inline-flex items-center gap-1 rounded-control border border-line bg-page px-2 py-1 text-xs font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
                            >
                              <Icon
                                name={isExpanded ? 'caret-down' : 'caret-right'}
                                size={12}
                              />
                              <span>{isExpanded ? 'Hide' : 'Details'}</span>
                            </button>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr className="bg-page">
                            <td colSpan={7} className="px-4 py-3">
                              <pre className="overflow-x-auto rounded-control border border-line bg-surface p-3 font-mono text-xs text-primary">
                                {JSON.stringify(entry.details, null, 2)}
                              </pre>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <PaginationBar
              total={total}
              limit={PAGE_LIMIT}
              offset={offset}
              onOffsetChange={setOffset}
              disabled={auditQuery.isFetching}
            />
          </>
        )}
      </section>

      <DataIoModal
        open={exportOpen}
        defaultTab="export"
        defaultExportTarget="audit"
        onClose={() => setExportOpen(false)}
      />
    </div>
  );
}
