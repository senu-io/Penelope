import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ModalDialog } from '../../components/ModalDialog';
import { useToast } from '../../components/ToastRegion';
import { ApiError, catalogApi, ledgerApi } from '../../lib/api';
import { formatQuantity } from '../../lib/format';
import type { MovementType, ProductResponse, StockAdjustmentRequest } from '../../lib/types';
import { useAuth } from '../auth/AuthContext';

type AdjustableMovementType = Exclude<MovementType, 'initial'>;

interface StockAdjustmentModalProps {
  open: boolean;
  product?: ProductResponse | null;
  onClose: () => void;
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function formatMovementName(type: AdjustableMovementType): string {
  switch (type) {
    case 'receive':
      return 'Receive';
    case 'dispatch':
      return 'Dispatch';
    case 'cycle_count':
      return 'Cycle count';
    case 'damage':
      return 'Damage';
  }
}

export function StockAdjustmentModal({ open, product = null, onClose }: StockAdjustmentModalProps) {
  const queryClient = useQueryClient();
  const { clearSession } = useAuth();
  const { showToast } = useToast();

  const [selectedProductId, setSelectedProductId] = useState('');
  const [movementType, setMovementType] = useState<AdjustableMovementType>('receive');
  const [quantity, setQuantity] = useState('');
  const [inboundUnitCost, setInboundUnitCost] = useState('');
  const [referenceCode, setReferenceCode] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // keep the same idempotency key across retries until the user edits form inputs
  const idempotencyKeyRef = useRef<string>(makeUuid());

  const productsQuery = useQuery({
    queryKey: ['catalog', 'products', 'selector'],
    queryFn: () =>
      catalogApi.listProducts({
        limit: 100,
        sort_by: 'sku',
        sort_dir: 'asc',
      }),
    enabled: open && !product,
    staleTime: 15_000,
  });

  useEffect(() => {
    if (!open) {
      return;
    }
    idempotencyKeyRef.current = makeUuid();
    setSelectedProductId(product?.id ?? '');
    setMovementType('receive');
    setQuantity('');
    setInboundUnitCost(product ? product.unit_cost_eur : '');
    setReferenceCode('');
    setReason('');
    setError(null);
    setSaving(false);
  }, [open, product]);

  const selectableProducts = productsQuery.data?.items ?? [];
  const activeProduct =
    product ?? selectableProducts.find((item) => item.id === selectedProductId) ?? null;

  function bumpIdempotencyKey() {
    idempotencyKeyRef.current = makeUuid();
  }

  function computeSignedDelta(): { deltaStr: string; numericDelta: number } | null {
    const raw = quantity.trim();
    if (!raw) {
      return null;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed === 0) {
      return null;
    }
    if (movementType === 'receive') {
      if (parsed <= 0) return null;
      return { deltaStr: raw.replace(/^\+/, ''), numericDelta: parsed };
    }
    if (movementType === 'dispatch' || movementType === 'damage') {
      if (parsed <= 0) return null;
      const absStr = raw.replace(/^[+-]/, '');
      return { deltaStr: `-${absStr}`, numericDelta: -parsed };
    }
    // cycle_count accepts positive or negative non-zero delta
    return { deltaStr: raw.replace(/^\+/, ''), numericDelta: parsed };
  }

  const deltaPreview = computeSignedDelta();
  const currentOnHand = activeProduct ? Number(activeProduct.quantity_on_hand) : null;
  const projectedOnHand =
    currentOnHand !== null && deltaPreview !== null ? currentOnHand + deltaPreview.numericDelta : null;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const targetId = product?.id ?? selectedProductId;
    if (!targetId) {
      setError('Select a product to adjust.');
      return;
    }

    const computed = computeSignedDelta();
    if (!computed) {
      setError(
        movementType === 'cycle_count'
          ? 'Enter a non-zero positive or negative quantity delta.'
          : 'Enter a positive quantity greater than zero.',
      );
      return;
    }

    if (activeProduct && !activeProduct.allow_fractional && !Number.isInteger(computed.numericDelta)) {
      setError(`Whole numbers only for ${activeProduct.base_unit} items.`);
      return;
    }

    if (movementType === 'receive') {
      const costRaw = inboundUnitCost.trim();
      const costNum = Number(costRaw);
      if (!costRaw || !Number.isFinite(costNum) || costNum < 0) {
        setError('Enter a valid inbound unit cost (0.00 or higher) for receipts.');
        return;
      }
    }

    const cleanReason = reason.trim();
    if (!cleanReason) {
      setError('Provide a reason for this stock movement.');
      return;
    }

    const payload: StockAdjustmentRequest = {
      product_id: targetId,
      movement_type: movementType,
      delta: computed.deltaStr,
      reason: cleanReason,
    };

    if (movementType === 'receive') {
      payload.inbound_unit_cost_eur = inboundUnitCost.trim();
    }
    if (referenceCode.trim()) {
      payload.reference_code = referenceCode.trim();
    }

    setSaving(true);
    setError(null);

    try {
      const res = await ledgerApi.recordAdjustment(payload, idempotencyKeyRef.current);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['catalog'] }),
        queryClient.invalidateQueries({ queryKey: ['ledger'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'summary'] }),
      ]);
      showToast({
        message: `Recorded ${formatMovementName(movementType).toLowerCase()} for ${res.product.sku}.`,
        tone: 'good',
      });
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearSession();
        return;
      }
      setError(err instanceof Error ? err.message : 'Unable to record stock adjustment.');
    } finally {
      setSaving(false);
    }
  }

  const quantityLabel =
    movementType === 'receive'
      ? 'Quantity received'
      : movementType === 'dispatch'
        ? 'Quantity dispatched'
        : movementType === 'damage'
          ? 'Quantity damaged'
          : 'Quantity delta (+ or -)';

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Record stock adjustment"
      subtitle={
        activeProduct
          ? `${activeProduct.sku} · ${activeProduct.name}`
          : 'Atomic, idempotent stock movement'
      }
    >
      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        {error && (
          <div
            role="alert"
            className="rounded-control border border-state-critical bg-page px-3 py-2.5 text-sm text-state-critical"
          >
            {error}
          </div>
        )}

        {!product && (
          <div>
            <label htmlFor="adj-product" className="mb-1 block text-xs font-medium text-primary">
              Product
            </label>
            <select
              id="adj-product"
              value={selectedProductId}
              onChange={(event) => {
                const nextId = event.target.value;
                setSelectedProductId(nextId);
                const found = selectableProducts.find((item) => item.id === nextId);
                if (found && movementType === 'receive' && !inboundUnitCost) {
                  setInboundUnitCost(found.unit_cost_eur);
                }
                bumpIdempotencyKey();
              }}
              className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary sm:text-sm"
            >
              <option value="">Select active SKU</option>
              {selectableProducts.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.sku} - {item.name} ({formatQuantity(item.quantity_on_hand, item.allow_fractional)}{' '}
                  {item.base_unit})
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="adj-type" className="mb-1 block text-xs font-medium text-primary">
              Movement type
            </label>
            <select
              id="adj-type"
              value={movementType}
              onChange={(event) => {
                setMovementType(event.target.value as AdjustableMovementType);
                bumpIdempotencyKey();
              }}
              className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary sm:text-sm"
            >
              <option value="receive">Receive (inbound)</option>
              <option value="dispatch">Dispatch (outbound)</option>
              <option value="cycle_count">Cycle count (+ / -)</option>
              <option value="damage">Damage / write-off</option>
            </select>
          </div>

          <div>
            <label htmlFor="adj-quantity" className="mb-1 block text-xs font-medium text-primary">
              {quantityLabel}
            </label>
            <input
              id="adj-quantity"
              type="text"
              inputMode="decimal"
              value={quantity}
              onChange={(event) => {
                setQuantity(event.target.value);
                bumpIdempotencyKey();
              }}
              placeholder={movementType === 'cycle_count' ? '+5 or -5' : '10'}
              className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 font-mono text-[16px] tabular-nums text-primary placeholder:text-quiet sm:text-sm"
            />
          </div>
        </div>

        {activeProduct && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line bg-page px-3 py-2 text-xs">
            <span className="text-quiet">
              Current on hand:{' '}
              <span className="font-mono tabular-nums text-primary">
                {formatQuantity(activeProduct.quantity_on_hand, activeProduct.allow_fractional)}{' '}
                {activeProduct.base_unit}
              </span>
            </span>
            {projectedOnHand !== null && (
              <span
                className={`font-mono tabular-nums font-medium ${
                  projectedOnHand < 0 ? 'text-state-critical' : 'text-primary'
                }`}
              >
                Projected: {formatQuantity(projectedOnHand, activeProduct.allow_fractional)}{' '}
                {activeProduct.base_unit}
              </span>
            )}
          </div>
        )}

        {movementType === 'receive' && (
          <div>
            <label htmlFor="adj-unit-cost" className="mb-1 block text-xs font-medium text-primary">
              Inbound unit cost (EUR)
            </label>
            <input
              id="adj-unit-cost"
              type="text"
              inputMode="decimal"
              value={inboundUnitCost}
              onChange={(event) => {
                setInboundUnitCost(event.target.value);
                bumpIdempotencyKey();
              }}
              placeholder="12.50"
              className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 font-mono text-[16px] tabular-nums text-primary placeholder:text-quiet sm:text-sm"
            />
            <p className="mt-1 text-xs text-quiet">
              Recalculates Moving Weighted Average (MWA) cost basis atomically.
            </p>
          </div>
        )}

        <div>
          <label htmlFor="adj-ref" className="mb-1 block text-xs font-medium text-primary">
            Reference code (optional)
          </label>
          <input
            id="adj-ref"
            type="text"
            value={referenceCode}
            onChange={(event) => {
              setReferenceCode(event.target.value);
              bumpIdempotencyKey();
            }}
            placeholder="PO-2026-089 or SO-4012"
            className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 font-mono text-[16px] text-primary placeholder:text-quiet sm:text-sm"
          />
        </div>

        <div>
          <label htmlFor="adj-reason" className="mb-1 block text-xs font-medium text-primary">
            Reason
          </label>
          <textarea
            id="adj-reason"
            rows={2}
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
              bumpIdempotencyKey();
            }}
            placeholder="Supplier delivery verified at dock 2"
            className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary placeholder:text-quiet sm:text-sm"
          />
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-control border border-line bg-page px-3.5 py-1.5 text-sm font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-control bg-primary px-4 py-1.5 text-sm font-medium text-page hover:opacity-90 disabled:opacity-50 transition-opacity duration-150 motion-reduce:transition-none"
          >
            {saving ? 'Recording...' : 'Record adjustment'}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
