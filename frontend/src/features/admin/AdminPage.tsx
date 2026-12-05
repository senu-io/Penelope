import { useState } from 'react';
import { Icon } from '../../components/Icon';
import { ApiKeysTab } from './ApiKeysTab';
import { UsersTab } from './UsersTab';

export function AdminPage() {
  const [tab, setTab] = useState<'users' | 'api_keys'>('users');

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-primary">Access &amp; API keys</h1>
        <p className="mt-0.5 text-xs text-quiet">
          Manage warehouse user accounts, role assignments, and scoped machine API keys
        </p>
      </div>

      <div
        role="tablist"
        aria-label="Administration sections"
        className="flex gap-2 border-b border-line pb-3"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'users'}
          onClick={() => setTab('users')}
          className={`inline-flex items-center gap-1.5 rounded-control px-3 py-1.5 text-xs font-medium transition-colors duration-150 motion-reduce:transition-none ${
            tab === 'users'
              ? 'bg-elevated font-semibold text-primary'
              : 'text-quiet hover:bg-elevated hover:text-primary'
          }`}
        >
          <Icon name="users" size={14} />
          <span>Users</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'api_keys'}
          onClick={() => setTab('api_keys')}
          className={`inline-flex items-center gap-1.5 rounded-control px-3 py-1.5 text-xs font-medium transition-colors duration-150 motion-reduce:transition-none ${
            tab === 'api_keys'
              ? 'bg-elevated font-semibold text-primary'
              : 'text-quiet hover:bg-elevated hover:text-primary'
          }`}
        >
          <Icon name="key" size={14} />
          <span>API keys</span>
        </button>
      </div>

      {tab === 'users' ? <UsersTab /> : <ApiKeysTab />}
    </div>
  );
}
