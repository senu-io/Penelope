import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../features/auth/AuthContext';
import { ApiError, catalogApi } from '../lib/api';
import { formatEur, formatQuantity } from '../lib/format';
import type { ProductResponse } from '../lib/types';
import { Icon } from './Icon';

type LookupState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'found'; product: ProductResponse }
  | { kind: 'not_found'; code: string }
  | { kind: 'error'; message: string };

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function getStockStatus(product: ProductResponse) {
  const onHand = Number(product.quantity_on_hand);
  const reorder = Number(product.reorder_point);
  if (Number.isFinite(onHand) && onHand <= 0) {
    return {
      icon: 'warning-octagon' as const,
      label: 'Out of stock',
      className: 'text-state-critical',
    };
  }
  if (Number.isFinite(onHand) && Number.isFinite(reorder) && onHand <= reorder) {
    return {
      icon: 'warning' as const,
      label: 'Low stock',
      className: 'text-state-warning',
    };
  }
  return {
    icon: 'check-circle' as const,
    label: 'In stock',
    className: 'text-state-good',
  };
}

export function QuickLookupBar() {
  const { clearSession } = useAuth();
  const [query, setQuery] = useState('');
  const [state, setState] = useState<LookupState>({ kind: 'idle' });
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const isPopoverOpen =
    state.kind === 'found' || state.kind === 'not_found' || state.kind === 'error';

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (
        event.key === '/' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !isEditableElement(event.target)
      ) {
        event.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        return;
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        return;
      }

      if (event.key === 'Escape' && isPopoverOpen) {
        setState({ kind: 'idle' });
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isPopoverOpen]);

  useEffect(() => {
    if (!isPopoverOpen) {
      return;
    }

    function handlePointerDown(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setState({ kind: 'idle' });
      }
    }

    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [isPopoverOpen]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      return;
    }

    setState({ kind: 'loading' });
    try {
      const product = await catalogApi.lookupProduct(trimmed);
      setState({ kind: 'found', product });
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          clearSession();
          return;
        }
        if (err.status === 404) {
          setState({ kind: 'not_found', code: trimmed });
          return;
        }
        setState({ kind: 'error', message: err.message });
        return;
      }
      setState({ kind: 'error', message: 'Lookup failed. Try again.' });
    }
  }

  function closePopover() {
    setState({ kind: 'idle' });
  }

  function handleClear() {
    setQuery('');
    setState({ kind: 'idle' });
    inputRef.current?.focus();
  }

  return (
    <div ref={containerRef} className="relative w-full">
      <form onSubmit={handleSubmit} role="search" aria-label="Quick product lookup">
        <label htmlFor="quick-lookup-input" className="sr-only">
          Scan barcode or enter SKU
        </label>
        <div className="flex items-center gap-2 rounded-control border border-line bg-surface px-2.5 py-1.5 focus-within:border-palette-lead transition-colors duration-150 motion-reduce:transition-none">
          <Icon name="barcode" size={16} className="text-quiet" />
          <input
            id="quick-lookup-input"
            ref={inputRef}
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              if (state.kind !== 'idle') {
                setState({ kind: 'idle' });
              }
            }}
            placeholder="Scan barcode or enter SKU"
            autoComplete="off"
            spellCheck={false}
            className="w-full min-w-0 bg-transparent text-[16px] text-primary placeholder:text-quiet focus:outline-none sm:text-sm"
          />
          {state.kind === 'loading' ? (
            <span className="shrink-0 text-xs text-quiet">Searching...</span>
          ) : query.length > 0 ? (
            <button
              type="button"
              onClick={handleClear}
              aria-label="Clear lookup"
              className="rounded-control p-0.5 text-quiet hover:bg-elevated hover:text-primary transition-colors duration-150 motion-reduce:transition-none"
            >
              <Icon name="x" size={14} />
            </button>
          ) : (
            <kbd className="hidden shrink-0 rounded border border-line bg-page px-1.5 py-0.5 font-mono text-[11px] text-quiet sm:inline-flex">
              /
            </kbd>
          )}
        </div>
      </form>

      {isPopoverOpen && (
        <div
          role="region"
          aria-label="Quick lookup result"
          className="absolute left-0 right-0 top-full z-30 mt-1.5 rounded-panel border border-line bg-surface p-3.5 shadow-sm"
        >
          {state.kind === 'found' && (() => {
            const product = state.product;
            const status = getStockStatus(product);
            return (
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-primary">
                        {product.sku}
                      </span>
                      {product.barcode && (
                        <span className="font-mono text-xs text-quiet">{product.barcode}</span>
                      )}
                      <span
                        className={`inline-flex items-center gap-1 text-xs font-medium ${status.className}`}
                      >
                        <Icon name={status.icon} size={14} />
                        {status.label}
                      </span>
                    </div>
                    <p
                      className="mt-1 truncate text-sm font-medium text-primary"
                      title={product.name}
                    >
                      {product.name}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={closePopover}
                    aria-label="Close lookup result"
                    className="rounded-control p-1 text-quiet hover:bg-elevated hover:text-primary transition-colors duration-150 motion-reduce:transition-none"
                  >
                    <Icon name="x" size={14} />
                  </button>
                </div>

                <dl className="grid grid-cols-3 gap-3 border-t border-line pt-2.5 text-xs">
                  <div>
                    <dt className="text-quiet">Bin</dt>
                    <dd className="mt-0.5 font-mono text-primary">
                      {product.bin_location || 'Unassigned'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-quiet">On hand</dt>
                    <dd className="mt-0.5 font-mono tabular-nums text-primary">
                      {formatQuantity(product.quantity_on_hand)} {product.base_unit}
                    </dd>
                    <dd className="font-mono tabular-nums text-[11px] text-quiet">
                      Reorder {formatQuantity(product.reorder_point)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-quiet">Valuation</dt>
                    <dd className="mt-0.5 font-mono tabular-nums text-primary">
                      {formatEur(product.line_valuation_eur)}
                    </dd>
                  </div>
                </dl>

                <div className="flex flex-wrap items-center gap-2 border-t border-line pt-2.5">
                  <Link
                    to={`/catalog?sku=${encodeURIComponent(product.sku)}`}
                    onClick={closePopover}
                    className="inline-flex items-center gap-1.5 rounded-control border border-line bg-page px-2.5 py-1 text-xs font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
                  >
                    Open in Catalog
                  </Link>
                  <Link
                    to={`/ledger?sku=${encodeURIComponent(product.sku)}`}
                    onClick={closePopover}
                    className="inline-flex items-center gap-1.5 rounded-control border border-line bg-page px-2.5 py-1 text-xs font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
                  >
                    View in Ledger
                  </Link>
                </div>
              </div>
            );
          })()}

          {state.kind === 'not_found' && (
            <div className="flex items-start justify-between gap-2 text-sm">
              <div className="flex items-start gap-2">
                <Icon name="info" size={16} className="mt-0.5 text-quiet" />
                <p className="text-primary">
                  No product matched <span className="font-mono">&quot;{state.code}&quot;</span>.
                  Check the SKU or barcode and try again.
                </p>
              </div>
              <button
                type="button"
                onClick={closePopover}
                aria-label="Close lookup result"
                className="rounded-control p-1 text-quiet hover:bg-elevated hover:text-primary transition-colors duration-150 motion-reduce:transition-none"
              >
                <Icon name="x" size={14} />
              </button>
            </div>
          )}

          {state.kind === 'error' && (
            <div className="flex items-start justify-between gap-2 text-sm">
              <div className="flex items-start gap-2">
                <Icon name="warning-octagon" size={16} className="mt-0.5 text-state-critical" />
                <p className="text-primary">{state.message}</p>
              </div>
              <button
                type="button"
                onClick={closePopover}
                aria-label="Close lookup result"
                className="rounded-control p-1 text-quiet hover:bg-elevated hover:text-primary transition-colors duration-150 motion-reduce:transition-none"
              >
                <Icon name="x" size={14} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
