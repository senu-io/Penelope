import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ChangeEvent } from 'react';
import { Icon } from '../../components/Icon';
import { ModalDialog } from '../../components/ModalDialog';
import { useToast } from '../../components/ToastRegion';
import { ApiError, dataIoApi } from '../../lib/api';
import type {
  DataIoExportTarget,
  DataIoFormat,
  ImportProductsResponse,
  ImportRowError,
} from '../../lib/types';
import { useAuth } from '../auth/AuthContext';

const MAX_IMPORT_BYTES = 10 * 1024 * 1024;

interface DataIoModalProps {
  open: boolean;
  defaultTab?: 'import' | 'export';
  defaultExportTarget?: DataIoExportTarget;
  onClose: () => void;
}

function extractRowErrors(details: unknown): ImportRowError[] {
  if (!details || typeof details !== 'object') {
    return [];
  }
  const maybe = (details as { errors?: unknown }).errors;
  if (!Array.isArray(maybe)) {
    return [];
  }
  return maybe.filter(
    (entry): entry is ImportRowError =>
      Boolean(entry) &&
      typeof entry === 'object' &&
      typeof (entry as ImportRowError).row === 'number' &&
      typeof (entry as ImportRowError).field === 'string' &&
      typeof (entry as ImportRowError).message === 'string',
  );
}

export function DataIoModal({
  open,
  defaultTab = 'import',
  defaultExportTarget = 'products',
  onClose,
}: DataIoModalProps) {
  const queryClient = useQueryClient();
  const { clearSession } = useAuth();
  const { showToast } = useToast();

  const [tab, setTab] = useState<'import' | 'export'>(defaultTab);
  const [importFormat, setImportFormat] = useState<DataIoFormat>('csv');
  const [rawPayload, setRawPayload] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [dryRunResult, setDryRunResult] = useState<ImportProductsResponse | null>(null);
  const [rowErrors, setRowErrors] = useState<ImportRowError[]>([]);
  const [importError, setImportError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<'dry_run' | 'commit' | 'export' | null>(null);

  const [exportTarget, setExportTarget] = useState<DataIoExportTarget>(defaultExportTarget);
  const [exportFormat, setExportFormat] = useState<DataIoFormat>('csv');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    setTab(defaultTab);
    setExportTarget(defaultExportTarget);
    setImportFormat('csv');
    setRawPayload('');
    setFileName(null);
    setDryRunResult(null);
    setRowErrors([]);
    setImportError(null);
    setExportError(null);
    setBusyAction(null);
  }, [open, defaultTab, defaultExportTarget]);

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    setDryRunResult(null);
    setRowErrors([]);
    setImportError(null);

    if (file.size > MAX_IMPORT_BYTES) {
      setImportError('File exceeds the 10 MB import size limit.');
      return;
    }

    const lower = file.name.toLowerCase();
    if (lower.endsWith('.json')) {
      setImportFormat('json');
    } else if (lower.endsWith('.csv')) {
      setImportFormat('csv');
    }

    try {
      const content = await file.text();
      setRawPayload(content);
      setFileName(file.name);
    } catch {
      setImportError('Unable to read the selected file.');
    }
  }

  async function runDryRun() {
    if (!rawPayload.trim()) {
      setImportError('Upload a file or paste CSV/JSON rows before validating.');
      return;
    }

    setBusyAction('dry_run');
    setImportError(null);
    setRowErrors([]);
    setDryRunResult(null);

    try {
      const res = await dataIoApi.importProducts(importFormat, true, rawPayload);
      setDryRunResult(res);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          clearSession();
          return;
        }
        const parsedErrors = extractRowErrors(err.details);
        setRowErrors(parsedErrors);
        setImportError(err.message);
      } else {
        setImportError('Validation request failed.');
      }
    } finally {
      setBusyAction(null);
    }
  }

  async function commitImport() {
    if (!dryRunResult || !rawPayload.trim()) {
      return;
    }

    setBusyAction('commit');
    setImportError(null);
    setRowErrors([]);

    try {
      const res = await dataIoApi.importProducts(importFormat, false, rawPayload);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['catalog'] }),
        queryClient.invalidateQueries({ queryKey: ['ledger'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', 'summary'] }),
      ]);
      showToast({
        message: `Imported ${res.created_count} products (${res.initial_movements} opening movements).`,
        tone: 'good',
      });
      onClose();
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          clearSession();
          return;
        }
        setRowErrors(extractRowErrors(err.details));
        setImportError(err.message);
      } else {
        setImportError('Import failed.');
      }
    } finally {
      setBusyAction(null);
    }
  }

  async function runExport() {
    setBusyAction('export');
    setExportError(null);

    try {
      const { blob, filename } = await dataIoApi.exportData(
        exportTarget,
        exportFormat,
        includeArchived,
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      showToast({ message: `Downloaded ${filename}.`, tone: 'good' });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearSession();
        return;
      }
      setExportError(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Data exchange"
      subtitle="Bulk CSV and JSON product import with dry-run preview, plus formula-safe exports"
      maxWidthClass="max-w-2xl"
    >
      <div className="space-y-4">
        <div role="tablist" aria-label="Data exchange mode" className="flex gap-2 border-b border-line pb-3">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'import'}
            onClick={() => setTab('import')}
            className={`inline-flex items-center gap-1.5 rounded-control px-3 py-1.5 text-xs font-medium transition-colors duration-150 motion-reduce:transition-none ${
              tab === 'import'
                ? 'bg-elevated font-semibold text-primary'
                : 'text-quiet hover:bg-elevated hover:text-primary'
            }`}
          >
            <Icon name="upload-simple" size={14} />
            <span>Import products</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'export'}
            onClick={() => setTab('export')}
            className={`inline-flex items-center gap-1.5 rounded-control px-3 py-1.5 text-xs font-medium transition-colors duration-150 motion-reduce:transition-none ${
              tab === 'export'
                ? 'bg-elevated font-semibold text-primary'
                : 'text-quiet hover:bg-elevated hover:text-primary'
            }`}
          >
            <Icon name="download-simple" size={14} />
            <span>Export data</span>
          </button>
        </div>

        {tab === 'import' ? (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="data-io-format"
                  className="mb-1 block text-xs font-medium text-primary"
                >
                  Format
                </label>
                <select
                  id="data-io-format"
                  value={importFormat}
                  onChange={(event) => {
                    setImportFormat(event.target.value as DataIoFormat);
                    setDryRunResult(null);
                    setRowErrors([]);
                  }}
                  className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary sm:text-sm"
                >
                  <option value="csv">CSV (RFC 4180)</option>
                  <option value="json">JSON array or items envelope</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="data-io-file"
                  className="mb-1 block text-xs font-medium text-primary"
                >
                  Upload file (max 10 MB)
                </label>
                <input
                  id="data-io-file"
                  type="file"
                  accept=".csv,.json,text/csv,application/json"
                  onChange={(event) => void handleFileChange(event)}
                  className="w-full rounded-control border border-line bg-page px-2 py-1 text-xs text-primary"
                />
                {fileName && (
                  <p className="mt-1 truncate font-mono text-[11px] text-quiet">
                    Loaded: {fileName}
                  </p>
                )}
              </div>
            </div>

            <div>
              <label
                htmlFor="data-io-payload"
                className="mb-1 block text-xs font-medium text-primary"
              >
                Import payload
              </label>
              <textarea
                id="data-io-payload"
                rows={7}
                value={rawPayload}
                onChange={(event) => {
                  setRawPayload(event.target.value);
                  setDryRunResult(null);
                  setRowErrors([]);
                  setImportError(null);
                }}
                placeholder="sku,name,category_code,base_unit,bin_location"
                className="w-full rounded-control border border-line bg-page p-2.5 font-mono text-[16px] text-primary placeholder:text-quiet sm:text-xs"
              />
              <p className="mt-1 text-xs text-quiet">
                Required columns: <span className="font-mono">sku</span>,{' '}
                <span className="font-mono">name</span>,{' '}
                <span className="font-mono">category_code</span>,{' '}
                <span className="font-mono">base_unit</span>,{' '}
                <span className="font-mono">bin_location</span>. Imports are all-or-nothing.
              </p>
            </div>

            {importError && (
              <div
                role="alert"
                className="rounded-control border border-state-critical bg-page px-3 py-2.5 text-sm text-state-critical"
              >
                {importError}
              </div>
            )}

            {rowErrors.length > 0 && (
              <div className="max-h-48 overflow-auto rounded-control border border-line bg-page">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-line bg-surface">
                      <th scope="col" className="px-3 py-2 font-medium text-quiet">
                        Row
                      </th>
                      <th scope="col" className="px-3 py-2 font-medium text-quiet">
                        Field
                      </th>
                      <th scope="col" className="px-3 py-2 font-medium text-quiet">
                        Code
                      </th>
                      <th scope="col" className="px-3 py-2 font-medium text-quiet">
                        Message
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {rowErrors.map((err, idx) => (
                      <tr key={`${err.row}-${err.field}-${idx}`}>
                        <td className="px-3 py-1.5 font-mono tabular-nums text-primary">
                          {err.row}
                        </td>
                        <td className="px-3 py-1.5 font-mono text-primary">{err.field}</td>
                        <td className="px-3 py-1.5 font-mono text-state-critical">{err.code}</td>
                        <td className="px-3 py-1.5 text-primary">{err.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {dryRunResult && (
              <div
                role="status"
                className="flex items-center gap-2 rounded-control border border-line bg-page px-3 py-2.5 text-sm text-primary"
              >
                <Icon name="check-circle" size={16} className="text-state-good" />
                <span>
                  Validated{' '}
                  <span className="font-mono font-semibold tabular-nums">
                    {dryRunResult.valid_rows}
                  </span>{' '}
                  {dryRunResult.valid_rows === 1 ? 'row' : 'rows'}. Ready to commit import.
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
              <button
                type="button"
                onClick={onClose}
                className="rounded-control border border-line bg-page px-3.5 py-1.5 text-sm font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void runDryRun()}
                className="rounded-control border border-line bg-page px-3.5 py-1.5 text-sm font-medium text-primary hover:bg-elevated disabled:opacity-50 transition-colors duration-150 motion-reduce:transition-none"
              >
                {busyAction === 'dry_run' ? 'Validating...' : 'Validate (Dry run)'}
              </button>
              <button
                type="button"
                disabled={!dryRunResult || busyAction !== null}
                onClick={() => void commitImport()}
                className="rounded-control bg-primary px-4 py-1.5 text-sm font-medium text-page hover:opacity-90 disabled:opacity-45 transition-opacity duration-150 motion-reduce:transition-none"
              >
                {busyAction === 'commit' ? 'Importing...' : 'Commit import'}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {exportError && (
              <div
                role="alert"
                className="rounded-control border border-state-critical bg-page px-3 py-2.5 text-sm text-state-critical"
              >
                {exportError}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="data-io-target"
                  className="mb-1 block text-xs font-medium text-primary"
                >
                  Dataset
                </label>
                <select
                  id="data-io-target"
                  value={exportTarget}
                  onChange={(event) => setExportTarget(event.target.value as DataIoExportTarget)}
                  className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary sm:text-sm"
                >
                  <option value="products">Products catalog</option>
                  <option value="ledger">Stock ledger</option>
                  <option value="audit">Audit log</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="data-io-export-format"
                  className="mb-1 block text-xs font-medium text-primary"
                >
                  Format
                </label>
                <select
                  id="data-io-export-format"
                  value={exportFormat}
                  onChange={(event) => setExportFormat(event.target.value as DataIoFormat)}
                  className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary sm:text-sm"
                >
                  <option value="csv">CSV (RFC 4180, formula-safe)</option>
                  <option value="json">JSON</option>
                </select>
              </div>
            </div>

            {exportTarget === 'products' && (
              <label className="inline-flex items-center gap-2 text-xs text-primary">
                <input
                  type="checkbox"
                  checked={includeArchived}
                  onChange={(event) => setIncludeArchived(event.target.checked)}
                  className="h-4 w-4 rounded border-line"
                />
                <span>Include archived products</span>
              </label>
            )}

            <p className="text-xs text-quiet">
              CSV exports escape leading formula characters to protect spreadsheet clients. Every
              export is recorded in the audit log.
            </p>

            <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
              <button
                type="button"
                onClick={onClose}
                className="rounded-control border border-line bg-page px-3.5 py-1.5 text-sm font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
              >
                Close
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void runExport()}
                className="inline-flex items-center gap-1.5 rounded-control bg-primary px-4 py-1.5 text-sm font-medium text-page hover:opacity-90 disabled:opacity-50 transition-opacity duration-150 motion-reduce:transition-none"
              >
                <Icon name="download-simple" size={15} />
                <span>{busyAction === 'export' ? 'Exporting...' : 'Download export'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </ModalDialog>
  );
}
