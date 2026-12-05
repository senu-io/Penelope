import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { ModalDialog } from '../../components/ModalDialog';
import { useToast } from '../../components/ToastRegion';
import { ApiError, catalogApi } from '../../lib/api';
import type { CategorySummaryResponse } from '../../lib/types';
import { useAuth } from '../auth/AuthContext';

interface CategoryManagerModalProps {
  open: boolean;
  categories: CategorySummaryResponse[];
  onClose: () => void;
}

export function CategoryManagerModal({ open, categories, onClose }: CategoryManagerModalProps) {
  const queryClient = useQueryClient();
  const { clearSession } = useAuth();
  const { showToast } = useToast();

  const [editing, setEditing] = useState<CategorySummaryResponse | null>(null);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) {
      setEditing(null);
      setName('');
      setCode('');
      setDescription('');
      setError(null);
      setSaving(false);
    }
  }, [open]);

  function startEdit(cat: CategorySummaryResponse) {
    setEditing(cat);
    setName(cat.name);
    setCode(cat.code);
    setDescription(cat.description);
    setError(null);
  }

  function resetForm() {
    setEditing(null);
    setName('');
    setCode('');
    setDescription('');
    setError(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedName = name.trim();
    const normalizedCode = code.trim().toUpperCase();
    if (!trimmedName || !normalizedCode) {
      setError('Category name and code are required.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      if (editing) {
        await catalogApi.updateCategory(editing.id, {
          name: trimmedName,
          code: normalizedCode,
          description: description.trim(),
        });
        showToast({ message: 'Category updated.', tone: 'good' });
      } else {
        await catalogApi.createCategory({
          name: trimmedName,
          code: normalizedCode,
          description: description.trim(),
        });
        showToast({ message: 'Category created.', tone: 'good' });
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['catalog', 'categories'] }),
        queryClient.invalidateQueries({ queryKey: ['catalog', 'products'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'summary'] }),
      ]);
      resetForm();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearSession();
        return;
      }
      setError(err instanceof Error ? err.message : 'Unable to save category.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Categories"
      subtitle="Organize SKUs by warehouse category"
      maxWidthClass="max-w-xl"
    >
      <form onSubmit={handleSubmit} className="space-y-3 border-b border-line pb-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium text-primary">
            {editing ? `Editing ${editing.code}` : 'New category'}
          </p>
          {editing && (
            <button
              type="button"
              onClick={resetForm}
              className="text-xs text-quiet underline-offset-2 hover:text-primary hover:underline"
            >
              Cancel edit
            </button>
          )}
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-control border border-state-critical bg-page px-3 py-2 text-xs text-state-critical"
          >
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label htmlFor="cat-name" className="mb-1 block text-xs font-medium text-primary">
              Name
            </label>
            <input
              id="cat-name"
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Fasteners"
              className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary placeholder:text-quiet sm:text-sm"
            />
          </div>
          <div>
            <label htmlFor="cat-code" className="mb-1 block text-xs font-medium text-primary">
              Code
            </label>
            <input
              id="cat-code"
              type="text"
              value={code}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
              placeholder="FST"
              className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 font-mono text-[16px] text-primary placeholder:text-quiet sm:text-sm"
            />
          </div>
        </div>

        <div>
          <label htmlFor="cat-description" className="mb-1 block text-xs font-medium text-primary">
            Description
          </label>
          <input
            id="cat-description"
            type="text"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Bolts, nuts, anchors, and washers"
            className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary placeholder:text-quiet sm:text-sm"
          />
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="rounded-control bg-primary px-3.5 py-1.5 text-xs font-medium text-page hover:opacity-90 disabled:opacity-50 transition-opacity duration-150 motion-reduce:transition-none"
          >
            {saving ? 'Saving...' : editing ? 'Save category' : 'Add category'}
          </button>
        </div>
      </form>

      <div className="mt-4">
        {categories.length === 0 ? (
          <p className="py-3 text-sm text-quiet">No categories created yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {categories.map((cat) => (
              <li key={cat.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-primary">{cat.code}</span>
                    <span className="truncate text-sm font-medium text-primary">{cat.name}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-quiet">
                    <span className="font-mono tabular-nums">{cat.active_product_count}</span> active
                    SKUs
                    {cat.description ? ` · ${cat.description}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => startEdit(cat)}
                  className="shrink-0 rounded-control border border-line bg-page px-2.5 py-1 text-xs font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
                >
                  Edit
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </ModalDialog>
  );
}
