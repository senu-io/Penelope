import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { Icon } from '../../components/Icon';
import { ModalDialog } from '../../components/ModalDialog';
import { useToast } from '../../components/ToastRegion';
import { adminApi, ApiError } from '../../lib/api';
import { formatAbsoluteTime, formatRelativeTime } from '../../lib/format';
import type { Role, UpdateUserRequest, UserResponse } from '../../lib/types';
import { useAuth } from '../auth/AuthContext';

export function UsersTab() {
  const queryClient = useQueryClient();
  const { clearSession } = useAuth();
  const { showToast } = useToast();

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<UserResponse | null>(null);
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [role, setRole] = useState<Role>('operator');
  const [isActive, setIsActive] = useState(true);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const usersQuery = useQuery({
    queryKey: ['admin', 'users'],
    queryFn: adminApi.listUsers,
    staleTime: 15_000,
  });

  useEffect(() => {
    if (usersQuery.error instanceof ApiError && usersQuery.error.status === 401) {
      clearSession();
    }
  }, [usersQuery.error, clearSession]);

  function openCreate() {
    setEditing(null);
    setEmail('');
    setFullName('');
    setRole('operator');
    setIsActive(true);
    setPassword('');
    setError(null);
    setModalOpen(true);
  }

  function openEdit(user: UserResponse) {
    setEditing(user);
    setEmail(user.email);
    setFullName(user.full_name);
    setRole(user.role);
    setIsActive(user.is_active);
    setPassword('');
    setError(null);
    setModalOpen(true);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanName = fullName.trim();
    if (!cleanName) {
      setError('Full name is required.');
      return;
    }

    if (!editing) {
      const cleanEmail = email.trim();
      if (!cleanEmail || !cleanEmail.includes('@')) {
        setError('Enter a valid email address.');
        return;
      }
      if (password.length < 12) {
        setError('Password must be at least 12 characters long.');
        return;
      }
    } else if (password.length > 0 && password.length < 12) {
      setError('Reset password must be at least 12 characters long.');
      return;
    }

    setSaving(true);
    setError(null);

    try {
      if (editing) {
        const payload: UpdateUserRequest = {
          full_name: cleanName,
          role,
          is_active: isActive,
        };
        if (password.length > 0) {
          payload.password = password;
        }
        await adminApi.updateUser(editing.id, payload);
        showToast({ message: `Updated ${editing.email}.`, tone: 'good' });
      } else {
        const created = await adminApi.createUser({
          email: email.trim(),
          full_name: cleanName,
          role,
          password,
        });
        showToast({ message: `Created user ${created.email}.`, tone: 'good' });
      }
      await queryClient.invalidateQueries({ queryKey: ['admin', 'users'] });
      setModalOpen(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearSession();
        return;
      }
      setError(err instanceof Error ? err.message : 'Unable to save user.');
    } finally {
      setSaving(false);
    }
  }

  const users = usersQuery.data?.items ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-quiet">
          Deactivating a user or resetting their password terminates active sessions immediately.
        </p>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex items-center gap-1.5 rounded-control bg-primary px-3.5 py-1.5 text-xs font-medium text-page hover:opacity-90 transition-opacity duration-150 motion-reduce:transition-none"
        >
          <Icon name="plus" size={14} />
          <span>New user</span>
        </button>
      </div>

      <section
        aria-label="Users table"
        className="rounded-panel border border-line bg-surface"
      >
        {usersQuery.isError && !usersQuery.data ? (
          <div role="alert" className="flex items-center justify-between gap-3 p-5">
            <p className="text-sm text-state-critical">
              {usersQuery.error instanceof Error ? usersQuery.error.message : 'Unable to load users.'}
            </p>
            <button
              type="button"
              onClick={() => void usersQuery.refetch()}
              className="rounded-control border border-line bg-page px-3 py-1.5 text-xs font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
            >
              Retry
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-line bg-page">
                  <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-xs font-medium text-quiet">
                    Email
                  </th>
                  <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-xs font-medium text-quiet">
                    Full name
                  </th>
                  <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-xs font-medium text-quiet">
                    Role
                  </th>
                  <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-xs font-medium text-quiet">
                    Status
                  </th>
                  <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-xs font-medium text-quiet">
                    Last login
                  </th>
                  <th scope="col" className="whitespace-nowrap px-4 py-2.5 text-right text-xs font-medium text-quiet">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {users.map((user) => (
                  <tr
                    key={user.id}
                    className="hover:bg-elevated/60 transition-colors duration-150 motion-reduce:transition-none"
                  >
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs text-primary">
                      {user.email}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-primary">{user.full_name}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs text-quiet">
                      {user.role}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5">
                      {user.is_active ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-state-good">
                          <Icon name="check-circle" size={14} />
                          Active
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-quiet">
                          <Icon name="x-circle" size={14} />
                          Inactive
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs tabular-nums text-quiet">
                      {user.last_login_at ? (
                        <time
                          dateTime={user.last_login_at}
                          title={formatAbsoluteTime(user.last_login_at)}
                        >
                          {formatRelativeTime(user.last_login_at)}
                        </time>
                      ) : (
                        'Never'
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => openEdit(user)}
                        className="inline-flex items-center gap-1 rounded-control border border-line bg-page px-2.5 py-1 text-xs font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
                      >
                        <Icon name="pencil-simple" size={13} />
                        <span>Edit</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ModalDialog
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? `Edit ${editing.email}` : 'New user'}
        subtitle={
          editing
            ? 'Update role, account status, or reset password'
            : 'Create an interactive warehouse user account'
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

          {!editing && (
            <div>
              <label htmlFor="user-email" className="mb-1 block text-xs font-medium text-primary">
                Email
              </label>
              <input
                id="user-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="operator@penelope.local"
                className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary placeholder:text-quiet sm:text-sm"
              />
            </div>
          )}

          <div>
            <label htmlFor="user-name" className="mb-1 block text-xs font-medium text-primary">
              Full name
            </label>
            <input
              id="user-name"
              type="text"
              value={fullName}
              onChange={(event) => setFullName(event.target.value)}
              placeholder="Alex Rivera"
              className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary placeholder:text-quiet sm:text-sm"
            />
          </div>

          <div>
            <label htmlFor="user-role" className="mb-1 block text-xs font-medium text-primary">
              Role
            </label>
            <select
              id="user-role"
              value={role}
              onChange={(event) => setRole(event.target.value as Role)}
              className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary sm:text-sm"
            >
              <option value="operator">Operator</option>
              <option value="manager">Manager</option>
              <option value="admin">Administrator</option>
            </select>
          </div>

          {editing && (
            <label className="flex items-center gap-2 text-xs text-primary">
              <input
                type="checkbox"
                checked={isActive}
                onChange={(event) => setIsActive(event.target.checked)}
                className="h-4 w-4 rounded border-line"
              />
              <span>Active account</span>
            </label>
          )}

          <div>
            <label htmlFor="user-password" className="mb-1 block text-xs font-medium text-primary">
              {editing ? 'Reset password (optional, min 12 chars)' : 'Password (min 12 chars)'}
            </label>
            <input
              id="user-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="w-full rounded-control border border-line bg-page px-2.5 py-1.5 text-[16px] text-primary sm:text-sm"
            />
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="rounded-control border border-line bg-page px-3.5 py-1.5 text-sm font-medium text-primary hover:bg-elevated transition-colors duration-150 motion-reduce:transition-none"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-control bg-primary px-4 py-1.5 text-sm font-medium text-page hover:opacity-90 disabled:opacity-50 transition-opacity duration-150 motion-reduce:transition-none"
            >
              {saving ? 'Saving...' : editing ? 'Save changes' : 'Create user'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
