import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { Icon } from '../../components/Icon';
import { ModalDialog } from '../../components/ModalDialog';
import { useToast } from '../../components/ToastRegion';
import { adminApi, ApiError } from '../../lib/api';
import { formatAbsoluteTime, formatRelativeTime } from '../../lib/format';
import type { ApiKeyResponse, ApiKeyScope } from '../../lib/types';
import { useAuth } from '../auth/AuthContext';

function getKeyStatus(key: ApiKeyResponse): { label: string; active: boolean } {
  if (key.revoked_at) {
    return { label: 'Revoked', active: false };
  }
  if (key.expires_at && new Date(key.expires_at).getTime() <= Date.now()) {
    return { label: 'Expired', active: false };
  }
  return { label: 'Active', active: true };
}

export function ApiKeysTab() {
  const queryClient = useQueryClient();
  const { clearSession } = useAuth();
  const { showToast } = useToast();

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [roleScope, setRoleScope] = useState<ApiKeyScope>('operator');
  const [expiresDate, setExpiresDate] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // ephemeral local state only: cleared immediately when the reveal dialog closes
  const [revealedKey, setRevealedKey] = useState<{ name: string; rawKey: string } | null>(null);
  const [revokingKey, setRevokingKey] = useState<ApiKeyResponse | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const keysQuery = useQuery({
    queryKey: ['admin', 'api-keys'],
    queryFn: adminApi.listApiKeys,
    staleTime: 15_000,
  });

  useEffect(() => {
    if (keysQuery.error instanceof ApiError && keysQuery.error.status === 401) {
      clearSession();
    }
  }, [keysQuery.error, clearSession]);

  function openCreate() {
    setName('');
    setRoleScope('operator');
    setExpiresDate('');
    setFormError(null);
    setCreateOpen(true);
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) {
      setFormError('API key name is required.');
      return;
    }

    setSaving(true);
    setFormError(null);

    try {
      const created = await adminApi.createApiKey({
        name: cleanName,
        role_scope: roleScope,
        expires_at: expiresDate ? `${expiresDate}T23:59:59Z` : null,
      });
      await queryClient.invalidateQueries({ queryKey: ['admin', 'api-keys'] });
      setCreateOpen(false);
      setRevealedKey({ name: created.api_key.name, rawKey: created.raw_key });
      showToast({ message: `Issued API key ${created.api_key.name}.`, tone: 'good' });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearSession();
        return;
      }
      setFormError(err instanceof Error ? err.message : 'Unable to issue API key.');
    } finally {
      setSaving(false);
    }
  }

  async function handleRevoke() {
    if (!revokingKey) {
      return;
    }
    setSaving(true);
    setRevokeError(null);

    try {
      await adminApi.revokeApiKey(revokingKey.id);
      await queryClient.invalidateQueries({ queryKey: ['admin', 'api-keys'] });
      showToast({ message: `Revoked API key ${revokingKey.name}.`, tone: 'good' });
      setRevokingKey(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearSession();
        return;
      }
      setRevokeError(err instanceof Error ? err.message : 'Unable to revoke API key.');
    } finally {
      setSaving(false);
    }
  }

  async function copyRevealedKey() {
    if (!revealedKey) {
      return;
    }
    try {
      await navigator.clipboard?.writeText(revealedKey.rawKey);
      showToast({ message: 'API key copied to clipboard.', tone: 'good' });
    } catch {
      showToast({ message: 'Copy failed. Select and copy the key manually.', tone: 'warning' });
    }
  }

  const keys = keysQuery.data?.items ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-quiet">
          Machine keys authenticate via <span className="font-mono">X-API-Key</span> and are stored
          only as SHA-256 hashes.
        </p>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex items-center gap-1.5 rounded-control bg-primary px-3.5 py-1.5 text-xs font-medium text-page hover:opacity-90 transition-opacity duration-150 motion-reduce:transition-none"
        >
          <Icon name="plus" size={14} />
          <span>Issue API key</span>
        </button>
      </div>

      <section
        aria-label="API keys table"
        className="rounded-panel border border-line bg-surface"
      >
        {keysQuery.isError && !keysQuery.data ? (
          <div role="alert" className="flex items-center justify-between gap-3 p-5">
            <p className="text-sm text-state-critical">
              {keysQuery.error instanceof Error
                ? keysQuery.error.message
                : 'Unable to load API keys.'}
            </p>
            <button
              type="button"
              onClick={() => void keysQuery.refetch()}
              className="rounded-control border border-line bg-page px-3 py-1.5 text-xs font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
            >
              Retry
            </button>
          </div>
        ) : keys.length === 0 ? (
          <p className="p-6 text-sm text-quiet">No API keys issued yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-line bg-page">
                  <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-xs font-medium text-quiet">
                    Name
                  </th>
                  <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-xs font-medium text-quiet">
                    Prefix
                  </th>
                  <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-xs font-medium text-quiet">
                    Scope
                  </th>
                  <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-xs font-medium text-quiet">
                    Last used
                  </th>
                  <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-xs font-medium text-quiet">
                    Expires
                  </th>
                  <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-xs font-medium text-quiet">
                    Status
                  </th>
                  <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right text-xs font-medium text-quiet">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {keys.map((item) => {
                  const status = getKeyStatus(item);
                  return (
                    <tr
                      key={item.id}
                      className="hover:bg-elevated/60 transition-colors duration-150 motion-reduce:transition-none"
                    >
                      <td className="whitespace-nowrap px-4 py-2.5 font-medium text-primary">
                        {item.name}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs text-quiet">
                        {item.key_prefix}...
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs text-primary">
                        {item.role_scope}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs tabular-nums text-quiet">
                        {item.last_used_at ? (
                          <time
                            dateTime={item.last_used_at}
                            title={formatAbsoluteTime(item.last_used_at)}
                          >
                            {formatRelativeTime(item.last_used_at)}
                          </time>
                        ) : (
                          'Never'
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs tabular-nums text-quiet">
                        {item.expires_at ? formatAbsoluteTime(item.expires_at) : 'No expiry'}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5">
                        {status.active ? (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-state-good">
                            <Icon name="check-circle" size={14} />
                            Active
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-quiet">
                            <Icon name="x-circle" size={14} />
                            {status.label}
                          </span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right">
                        {!item.revoked_at && (
                          <button
                            type="button"
                            onClick={() => {
                              setRevokeError(null);
                              setRevokingKey(item);
                            }}
                            className="rounded-control border border-line bg-page px-2.5 py-1 text-xs font-medium text-state-critical hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
                          >
                            Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ModalDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Issue API key"
        subtitle="Create a scoped machine credential"
      >
        <form onSubmit={handleCreate} noValidate className="space-y-4">
          {formError && (
            <div
              role="alert"
              className="rounded-control border border-state-critical bg-page px-3 py-2.5 text-sm text-state-critical"
            >
              {formError}
            </div>
          )}

          <div>
            <label htmlFor="key-name" className="mb-1 block text-xs font-medium text-primary">
              Key name
            </label>
            <input
              id="key-name"
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Dock 1 barcode scanner"
              className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary placeholder:text-quiet sm:text-sm"
            />
          </div>

          <div>
            <label htmlFor="key-scope" className="mb-1 block text-xs font-medium text-primary">
              Role scope
            </label>
            <select
              id="key-scope"
              value={roleScope}
              onChange={(event) => setRoleScope(event.target.value as ApiKeyScope)}
              className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary sm:text-sm"
            >
              <option value="readonly">Readonly (catalog, ledger, dashboard read)</option>
              <option value="operator">Operator (read + stock adjustments)</option>
              <option value="manager">Manager (catalog, ledger, data_io, operational audit)</option>
            </select>
          </div>

          <div>
            <label htmlFor="key-expires" className="mb-1 block text-xs font-medium text-primary">
              Expiration date (optional)
            </label>
            <input
              id="key-expires"
              type="date"
              value={expiresDate}
              onChange={(event) => setExpiresDate(event.target.value)}
              className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 font-mono text-[16px] text-primary sm:text-sm"
            />
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="rounded-control border border-line bg-page px-3.5 py-1.5 text-sm font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-control bg-primary px-4 py-1.5 text-sm font-medium text-page hover:opacity-90 disabled:opacity-50 transition-opacity duration-150 motion-reduce:transition-none"
            >
              {saving ? 'Issuing...' : 'Issue key'}
            </button>
          </div>
        </form>
      </ModalDialog>

      <ModalDialog
        open={Boolean(revealedKey)}
        onClose={() => setRevealedKey(null)}
        title="API key issued"
        subtitle={revealedKey?.name}
      >
        {revealedKey && (
          <div className="space-y-4">
            <div className="flex items-start gap-2 rounded-control border border-line bg-page p-3 text-xs text-primary">
              <Icon name="warning" size={16} className="mt-0.5 text-state-warning" />
              <p>
                Copy and store this API key now. It will not be shown again after you close this
                dialog.
              </p>
            </div>

            <div className="rounded-control border border-line bg-page p-3">
              <code
                data-testid="revealed-api-key"
                className="block break-all font-mono text-xs text-primary"
              >
                {revealedKey.rawKey}
              </code>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
              <button
                type="button"
                onClick={() => void copyRevealedKey()}
                className="inline-flex items-center gap-1.5 rounded-control border border-line bg-page px-3.5 py-1.5 text-sm font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
              >
                <Icon name="copy" size={15} />
                <span>Copy key</span>
              </button>
              <button
                type="button"
                onClick={() => setRevealedKey(null)}
                className="rounded-control bg-primary px-4 py-1.5 text-sm font-medium text-page hover:opacity-90 transition-opacity duration-150 motion-reduce:transition-none"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </ModalDialog>

      <ModalDialog
        open={Boolean(revokingKey)}
        onClose={() => setRevokingKey(null)}
        title="Revoke API key"
        subtitle={revokingKey ? `${revokingKey.name} (${revokingKey.key_prefix}...)` : undefined}
      >
        {revokingKey && (
          <div className="space-y-4">
            {revokeError && (
              <div
                role="alert"
                className="rounded-control border border-state-critical bg-page px-3 py-2.5 text-sm text-state-critical"
              >
                {revokeError}
              </div>
            )}
            <p className="text-sm text-primary">
              Revoking <span className="font-semibold">{revokingKey.name}</span> immediately blocks
              all requests using prefix{' '}
              <span className="font-mono">{revokingKey.key_prefix}...</span>. This cannot be undone.
            </p>
            <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
              <button
                type="button"
                onClick={() => setRevokingKey(null)}
                className="rounded-control border border-line bg-page px-3.5 py-1.5 text-sm font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleRevoke()}
                className="rounded-control bg-state-critical px-4 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50 transition-opacity duration-150 motion-reduce:transition-none"
              >
                {saving ? 'Revoking...' : 'Confirm revoke'}
              </button>
            </div>
          </div>
        )}
      </ModalDialog>
    </div>
  );
}
