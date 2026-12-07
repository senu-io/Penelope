import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Icon } from '../../components/Icon';
import { SlideOver } from '../../components/SlideOver';
import { useToast } from '../../components/ToastRegion';
import { ApiError, catalogApi } from '../../lib/api';
import type {
  BaseUnit,
  CategorySummaryResponse,
  CreateProductRequest,
  ProductResponse,
  UpdateProductRequest,
} from '../../lib/types';
import { useAuth } from '../auth/AuthContext';

interface ProductDrawerProps {
  open: boolean;
  product: ProductResponse | null;
  categories: CategorySummaryResponse[];
  onClose: () => void;
}

const BASE_UNITS: readonly { value: BaseUnit; label: string; supportsFractional: boolean }[] = [
  { value: 'ea', label: 'Each (ea)', supportsFractional: false },
  { value: 'box', label: 'Box (box)', supportsFractional: false },
  { value: 'pallet', label: 'Pallet (pallet)', supportsFractional: false },
  { value: 'kg', label: 'Kilogram (kg)', supportsFractional: true },
  { value: 'l', label: 'Liter (l)', supportsFractional: true },
  { value: 'm', label: 'Meter (m)', supportsFractional: true },
];

function unitSupportsFractional(unit: BaseUnit): boolean {
  return unit === 'kg' || unit === 'l' || unit === 'm';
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

export function ProductDrawer({ open, product, categories, onClose }: ProductDrawerProps) {
  const isEdit = product !== null;
  const queryClient = useQueryClient();
  const { permissions, clearSession } = useAuth();
  const { showToast } = useToast();

  const [sku, setSku] = useState('');
  const [barcode, setBarcode] = useState('');
  const [name, setName] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [binLocation, setBinLocation] = useState('');
  const [baseUnit, setBaseUnit] = useState<BaseUnit>('ea');
  const [allowFractional, setAllowFractional] = useState(false);
  const [reorderPoint, setReorderPoint] = useState('0');
  const [unitPriceEur, setUnitPriceEur] = useState('0.00');
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [isArchived, setIsArchived] = useState(false);

  const [initialQuantity, setInitialQuantity] = useState('');
  const [initialUnitCost, setInitialUnitCost] = useState('');
  const [initialRefCode, setInitialRefCode] = useState('');
  const [initialReason, setInitialReason] = useState('');

  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const idempotencyKeyRef = useRef<string>(makeUuid());

  useEffect(() => {
    if (!open) {
      return;
    }
    idempotencyKeyRef.current = makeUuid();
    setError(null);
    setSaving(false);

    if (product) {
      setSku(product.sku);
      setBarcode(product.barcode ?? '');
      setName(product.name);
      setCategoryId(product.category_id);
      setBinLocation(product.bin_location);
      setBaseUnit(product.base_unit);
      setAllowFractional(product.allow_fractional);
      setReorderPoint(product.reorder_point);
      setUnitPriceEur(product.unit_price_eur);
      setDescription(product.description);
      setNotes(product.notes ?? '');
      setIsArchived(product.is_archived);
      setInitialQuantity('');
      setInitialUnitCost('');
      setInitialRefCode('');
      setInitialReason('');
    } else {
      setSku('');
      setBarcode('');
      setName('');
      setCategoryId(categories[0]?.id ?? '');
      setBinLocation('');
      setBaseUnit('ea');
      setAllowFractional(false);
      setReorderPoint('0');
      setUnitPriceEur('0.00');
      setDescription('');
      setNotes('');
      setIsArchived(false);
      setInitialQuantity('');
      setInitialUnitCost('');
      setInitialRefCode('');
      setInitialReason('');
    }
  }, [open, product, categories]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanSku = sku.trim().toUpperCase();
    const cleanName = name.trim();
    const cleanBin = binLocation.trim();
    const cleanBarcode = barcode.trim();

    if (!cleanSku) {
      setError('SKU is required.');
      return;
    }
    if (!cleanName) {
      setError('Product name is required.');
      return;
    }
    if (!categoryId) {
      setError('Select a category.');
      return;
    }
    if (!cleanBin) {
      setError('Bin location is required.');
      return;
    }
    if (cleanBarcode && !/^[\x21-\x7E]{4,64}$/.test(cleanBarcode)) {
      setError('Barcode must be 4 to 64 printable ASCII characters without spaces.');
      return;
    }

    if (!isEdit) {
      const initQtyTrimmed = initialQuantity.trim();
      const initCostTrimmed = initialUnitCost.trim();
      const hasOpeningFields = Boolean(
        initQtyTrimmed || initCostTrimmed || initialRefCode.trim() || initialReason.trim(),
      );

      if (hasOpeningFields) {
        if (!initQtyTrimmed) {
          setError('Enter an initial quantity to record opening stock, or clear the opening stock fields.');
          return;
        }
        const parsedQty = Number(initQtyTrimmed);
        if (!/^\d+(\.\d+)?$/.test(initQtyTrimmed) || !Number.isFinite(parsedQty) || parsedQty <= 0) {
          setError(
            'Initial quantity must be a positive number using a dot for decimals, or leave blank for zero opening stock.',
          );
          return;
        }
        const fractionalEnabled = unitSupportsFractional(baseUnit) && allowFractional;
        if (!fractionalEnabled && initQtyTrimmed.includes('.') && !/^\d+(\.0+)?$/.test(initQtyTrimmed)) {
          setError('Whole-unit products require an integer initial quantity.');
          return;
        }
        if (initCostTrimmed) {
          const parsedCost = Number(initCostTrimmed);
          if (!/^\d+(\.\d+)?$/.test(initCostTrimmed) || !Number.isFinite(parsedCost) || parsedCost < 0) {
            setError('Initial unit cost must be a non-negative number using a dot for decimals.');
            return;
          }
        }
      }
    }

    setSaving(true);
    setError(null);

    try {
      if (isEdit && product) {
        const payload: UpdateProductRequest = {
          sku: cleanSku,
          name: cleanName,
          category_id: categoryId,
          bin_location: cleanBin,
          reorder_point: reorderPoint.trim() || '0',
          unit_price_eur: unitPriceEur.trim() || '0.00',
          description: description.trim(),
          is_archived: isArchived,
        };

        const prevBarcode = product.barcode ?? '';
        if (cleanBarcode !== prevBarcode) {
          payload.barcode = cleanBarcode === '' ? null : cleanBarcode;
        }

        if (permissions.can_view_confidential_notes) {
          const prevNotes = product.notes ?? '';
          const nextNotes = notes.trim();
          if (nextNotes !== prevNotes) {
            payload.notes = nextNotes === '' ? null : nextNotes;
          }
        }

        await catalogApi.updateProduct(product.id, payload);
        showToast({ message: `Updated ${cleanSku}.`, tone: 'good' });
      } else {
        const payload: CreateProductRequest = {
          sku: cleanSku,
          barcode: cleanBarcode === '' ? null : cleanBarcode,
          name: cleanName,
          description: description.trim(),
          category_id: categoryId,
          base_unit: baseUnit,
          allow_fractional: unitSupportsFractional(baseUnit) ? allowFractional : false,
          bin_location: cleanBin,
          reorder_point: reorderPoint.trim() || '0',
          unit_price_eur: unitPriceEur.trim() || '0.00',
        };

        if (permissions.can_view_confidential_notes && notes.trim()) {
          payload.notes = notes.trim();
        }

        const initQtyTrimmed = initialQuantity.trim();
        if (initQtyTrimmed) {
          payload.initial_quantity = initQtyTrimmed;
          payload.initial_unit_cost_eur = initialUnitCost.trim() || '0.00';
          if (initialRefCode.trim()) {
            payload.initial_reference_code = initialRefCode.trim();
          }
          payload.initial_reason = initialReason.trim() || 'Initial stock count';
          payload.idempotency_key = idempotencyKeyRef.current;
        }

        await catalogApi.createProduct(payload);
        showToast({ message: `Created ${cleanSku}.`, tone: 'good' });
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['catalog'] }),
        queryClient.invalidateQueries({ queryKey: ['ledger'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'summary'] }),
      ]);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearSession();
        return;
      }
      setError(err instanceof Error ? err.message : 'Unable to save product.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <SlideOver
      open={open}
      onClose={onClose}
      title={isEdit && product ? `Edit ${product.sku}` : 'New product'}
      subtitle={
        isEdit
          ? 'Update SKU metadata, reorder point, or confidential notes'
          : 'Create a catalog SKU with optional opening stock'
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

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="prod-sku" className="mb-1 block text-xs font-medium text-primary">
              SKU
            </label>
            <input
              id="prod-sku"
              type="text"
              value={sku}
              onChange={(event) => setSku(event.target.value.toUpperCase())}
              placeholder="HV-204-BRG"
              className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 font-mono text-[16px] text-primary placeholder:text-quiet sm:text-sm"
            />
          </div>

          <div>
            <label htmlFor="prod-barcode" className="mb-1 block text-xs font-medium text-primary">
              Barcode (optional)
            </label>
            <input
              id="prod-barcode"
              type="text"
              value={barcode}
              onChange={(event) => setBarcode(event.target.value)}
              placeholder="5901234123457"
              className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 font-mono text-[16px] text-primary placeholder:text-quiet sm:text-sm"
            />
          </div>
        </div>

        <div>
          <label htmlFor="prod-name" className="mb-1 block text-xs font-medium text-primary">
            Product name
          </label>
          <input
            id="prod-name"
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Sealed Roller Bearing 6204"
            className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary placeholder:text-quiet sm:text-sm"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="prod-category" className="mb-1 block text-xs font-medium text-primary">
              Category
            </label>
            <select
              id="prod-category"
              value={categoryId}
              onChange={(event) => setCategoryId(event.target.value)}
              className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary sm:text-sm"
            >
              <option value="">Select category</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name} ({cat.code})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="prod-bin" className="mb-1 block text-xs font-medium text-primary">
              Bin location
            </label>
            <input
              id="prod-bin"
              type="text"
              value={binLocation}
              onChange={(event) => setBinLocation(event.target.value)}
              placeholder="A-04-02"
              className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 font-mono text-[16px] text-primary placeholder:text-quiet sm:text-sm"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="prod-unit" className="mb-1 block text-xs font-medium text-primary">
              Base unit
            </label>
            {isEdit ? (
              <p
                id="prod-unit"
                className="rounded-control border border-line bg-elevated px-2.5 py-1.5 font-mono text-sm text-quiet"
              >
                {baseUnit} {allowFractional ? '(fractional enabled)' : '(whole units)'}
              </p>
            ) : (
              <select
                id="prod-unit"
                value={baseUnit}
                onChange={(event) => {
                  const next = event.target.value as BaseUnit;
                  setBaseUnit(next);
                  if (!unitSupportsFractional(next)) {
                    setAllowFractional(false);
                  }
                }}
                className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary sm:text-sm"
              >
                {BASE_UNITS.map((unit) => (
                  <option key={unit.value} value={unit.value}>
                    {unit.label}
                  </option>
                ))}
              </select>
            )}
          </div>

          {!isEdit && (
            <div className="flex items-end pb-1.5">
              <label className="inline-flex items-center gap-2 text-xs text-primary">
                <input
                  type="checkbox"
                  checked={allowFractional}
                  disabled={!unitSupportsFractional(baseUnit)}
                  onChange={(event) => setAllowFractional(event.target.checked)}
                  className="h-4 w-4 rounded border-line"
                />
                <span>Allow fractional quantities (kg, l, m)</span>
              </label>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="prod-reorder" className="mb-1 block text-xs font-medium text-primary">
              Reorder point
            </label>
            <input
              id="prod-reorder"
              type="text"
              inputMode="decimal"
              value={reorderPoint}
              onChange={(event) => setReorderPoint(event.target.value)}
              className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 font-mono text-[16px] tabular-nums text-primary sm:text-sm"
            />
          </div>

          <div>
            <label htmlFor="prod-price" className="mb-1 block text-xs font-medium text-primary">
              Unit price (EUR)
            </label>
            <input
              id="prod-price"
              type="text"
              inputMode="decimal"
              value={unitPriceEur}
              onChange={(event) => setUnitPriceEur(event.target.value)}
              className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 font-mono text-[16px] tabular-nums text-primary sm:text-sm"
            />
          </div>
        </div>

        <div>
          <label htmlFor="prod-desc" className="mb-1 block text-xs font-medium text-primary">
            Description
          </label>
          <textarea
            id="prod-desc"
            rows={2}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Technical specifications or packaging notes"
            className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary placeholder:text-quiet sm:text-sm"
          />
        </div>

        {permissions.can_view_confidential_notes && (
          <div className="rounded-control border border-line bg-page p-3">
            <label
              htmlFor="prod-notes"
              className="mb-1 flex items-center gap-1.5 text-xs font-medium text-primary"
            >
              <Icon name="lock-key" size={14} className="text-quiet" />
              <span>Confidential notes</span>
            </label>
            <textarea
              id="prod-notes"
              rows={2}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              placeholder="Supplier contract terms or internal pricing notes"
              className="w-full rounded-control border border-line bg-surface px-2.5 py-1.5 text-[16px] text-primary placeholder:text-quiet sm:text-sm"
            />
            <p className="mt-1 text-xs text-quiet">
              AES-256-GCM encrypted at rest. Visible only to Managers and Administrators.
            </p>
          </div>
        )}

        {!isEdit && (
          <fieldset className="space-y-3 rounded-control border border-line bg-page p-3">
            <legend className="px-1 text-xs font-medium text-primary">
              Opening stock (optional)
            </legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="prod-init-qty"
                  className="mb-1 block text-xs font-medium text-primary"
                >
                  Initial quantity
                </label>
                <input
                  id="prod-init-qty"
                  type="text"
                  inputMode="decimal"
                  value={initialQuantity}
                  onChange={(event) => {
                    setInitialQuantity(event.target.value);
                    idempotencyKeyRef.current = makeUuid();
                  }}
                  placeholder="0"
                  className="w-full rounded-control border border-line bg-surface px-2.5 py-1.5 font-mono text-[16px] tabular-nums text-primary sm:text-sm"
                />
              </div>
              <div>
                <label
                  htmlFor="prod-init-cost"
                  className="mb-1 block text-xs font-medium text-primary"
                >
                  Initial unit cost (EUR)
                </label>
                <input
                  id="prod-init-cost"
                  type="text"
                  inputMode="decimal"
                  value={initialUnitCost}
                  onChange={(event) => {
                    setInitialUnitCost(event.target.value);
                    idempotencyKeyRef.current = makeUuid();
                  }}
                  placeholder="0.00"
                  className="w-full rounded-control border border-line bg-surface px-2.5 py-1.5 font-mono text-[16px] tabular-nums text-primary sm:text-sm"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="prod-init-ref"
                  className="mb-1 block text-xs font-medium text-primary"
                >
                  Reference code
                </label>
                <input
                  id="prod-init-ref"
                  type="text"
                  value={initialRefCode}
                  onChange={(event) => setInitialRefCode(event.target.value)}
                  placeholder="INIT-2026"
                  className="w-full rounded-control border border-line bg-surface px-2.5 py-1.5 font-mono text-[16px] text-primary sm:text-sm"
                />
              </div>
              <div>
                <label
                  htmlFor="prod-init-reason"
                  className="mb-1 block text-xs font-medium text-primary"
                >
                  Reason
                </label>
                <input
                  id="prod-init-reason"
                  type="text"
                  value={initialReason}
                  onChange={(event) => setInitialReason(event.target.value)}
                  placeholder="Initial warehouse count"
                  className="w-full rounded-control border border-line bg-surface px-2.5 py-1.5 text-[16px] text-primary sm:text-sm"
                />
              </div>
            </div>
          </fieldset>
        )}

        {isEdit && (
          <label className="flex items-center gap-2 rounded-control border border-line bg-page px-3 py-2.5 text-xs text-primary">
            <input
              type="checkbox"
              checked={isArchived}
              onChange={(event) => setIsArchived(event.target.checked)}
              className="h-4 w-4 rounded border-line"
            />
            <span>Archive product (hide from active catalog and block stock movements)</span>
          </label>
        )}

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
            {saving ? 'Saving...' : isEdit ? 'Save changes' : 'Create product'}
          </button>
        </div>
      </form>
    </SlideOver>
  );
}
