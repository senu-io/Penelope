import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../features/auth/AuthContext';
import { Icon, type IconName } from './Icon';
import { QuickLookupBar } from './QuickLookupBar';
import { useTheme } from './ThemeContext';

interface NavDestination {
  to: string;
  label: string;
  mobileLabel: string;
  icon: IconName;
  end?: boolean;
}

function formatRoleLabel(role: string | undefined): string {
  switch (role) {
    case 'admin':
      return 'Administrator';
    case 'manager':
      return 'Manager';
    case 'operator':
      return 'Operator';
    default:
      return 'Signed in';
  }
}

export function AppShell() {
  const { me, user, permissions, signOut } = useAuth();
  const { theme, toggleTheme } = useTheme();

  const mainNavItems: NavDestination[] = [
    { to: '/', label: 'Overview', mobileLabel: 'Overview', icon: 'squares-four', end: true },
    { to: '/catalog', label: 'Catalog', mobileLabel: 'Catalog', icon: 'package' },
    { to: '/ledger', label: 'Stock ledger', mobileLabel: 'Ledger', icon: 'arrows-left-right' },
  ];

  if (permissions.can_manage) {
    mainNavItems.push({
      to: '/audit',
      label: 'Audit log',
      mobileLabel: 'Audit',
      icon: 'clock-counter-clockwise',
    });
  }

  const adminItem: NavDestination | null = permissions.is_admin
    ? { to: '/admin', label: 'Access & API keys', mobileLabel: 'Admin', icon: 'key' }
    : null;

  const mobileNavItems = adminItem ? [...mainNavItems, adminItem] : mainNavItems;
  const roleLabel = formatRoleLabel(user?.role ?? me?.effective_role);
  const accountLabel = user?.full_name || user?.email || 'Account';
  const themeLabel = theme === 'light' ? 'Dark mode' : 'Light mode';
  const themeIcon: IconName = theme === 'light' ? 'moon' : 'sun';

  return (
    <div className="flex min-h-dvh bg-page text-primary">
      <aside className="app-chrome hidden sm:sticky sm:top-0 sm:flex sm:h-dvh sm:w-[220px] sm:shrink-0 sm:flex-col sm:border-r sm:border-line sm:bg-surface">
        <div className="flex items-center gap-2.5 border-b border-line px-4 py-4">
          <img
            src="/assets/logo/logo_64.png"
            alt="Penelope"
            width={24}
            height={24}
            className="h-6 w-6 shrink-0 rounded-control"
          />
          <div className="min-w-0">
            <p className="font-brand text-base font-bold leading-tight tracking-tight text-primary">
              Penelope
            </p>
            <p className="truncate text-xs text-quiet">{roleLabel}</p>
          </div>
        </div>

        <nav aria-label="Main navigation" className="flex-1 space-y-1 px-2.5 py-3">
          {mainNavItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `flex items-center gap-2.5 rounded-control px-2.5 py-2 text-sm transition-colors duration-150 motion-reduce:transition-none ${
                  isActive
                    ? 'bg-elevated font-semibold text-primary'
                    : 'font-medium text-quiet hover:bg-elevated hover:text-primary'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  <Icon name={item.icon} weight={isActive ? 'fill' : 'regular'} size={18} />
                  <span className="truncate">{item.label}</span>
                </>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="space-y-1 border-t border-line px-2.5 py-3">
          {adminItem && (
            <NavLink
              to={adminItem.to}
              className={({ isActive }) =>
                `flex items-center gap-2.5 rounded-control px-2.5 py-2 text-sm transition-colors duration-150 motion-reduce:transition-none ${
                  isActive
                    ? 'bg-elevated font-semibold text-primary'
                    : 'font-medium text-quiet hover:bg-elevated hover:text-primary'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  <Icon name={adminItem.icon} weight={isActive ? 'fill' : 'regular'} size={18} />
                  <span className="truncate">{adminItem.label}</span>
                </>
              )}
            </NavLink>
          )}

          <button
            type="button"
            onClick={toggleTheme}
            className="flex w-full items-center gap-2.5 rounded-control px-2.5 py-2 text-left text-sm font-medium text-quiet hover:bg-elevated hover:text-primary transition-colors duration-150 motion-reduce:transition-none"
          >
            <Icon name={themeIcon} size={18} />
            <span>{themeLabel}</span>
          </button>

          <div className="mt-2 border-t border-line pt-2">
            <p className="truncate px-2.5 text-xs text-quiet" title={accountLabel}>
              {accountLabel}
            </p>
            <button
              type="button"
              onClick={() => void signOut()}
              className="mt-1 flex w-full items-center gap-2.5 rounded-control px-2.5 py-2 text-left text-sm font-medium text-quiet hover:bg-elevated hover:text-primary transition-colors duration-150 motion-reduce:transition-none"
            >
              <Icon name="sign-out" size={18} />
              <span>Sign out</span>
            </button>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="app-chrome sticky top-0 z-20 flex items-center gap-3 border-b border-line bg-page px-4 py-2.5 sm:px-6">
          <img
            src="/assets/logo/logo_64.png"
            alt="Penelope"
            width={22}
            height={22}
            className="h-[22px] w-[22px] shrink-0 rounded-control sm:hidden"
          />
          <div className="max-w-md flex-1">
            <QuickLookupBar />
          </div>
          <div className="flex items-center gap-1 sm:hidden">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={themeLabel}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-control text-quiet hover:bg-elevated hover:text-primary transition-colors duration-150 motion-reduce:transition-none"
            >
              <Icon name={themeIcon} size={18} />
            </button>
            <button
              type="button"
              onClick={() => void signOut()}
              aria-label="Sign out"
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-control text-quiet hover:bg-elevated hover:text-primary transition-colors duration-150 motion-reduce:transition-none"
            >
              <Icon name="sign-out" size={18} />
            </button>
          </div>
        </header>

        <main className="flex-1 px-4 py-6 pb-24 sm:px-6 sm:pb-8">
          <div className="mx-auto w-full max-w-6xl">
            <Outlet />
          </div>
        </main>
      </div>

      <div className="app-chrome fixed inset-x-0 bottom-0 z-30 border-t border-line bg-page pb-[env(safe-area-inset-bottom)] sm:hidden">
        <nav aria-label="Mobile navigation" className="grid auto-cols-fr grid-flow-col">
          {mobileNavItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `flex min-h-[44px] flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[11px] transition-colors duration-150 motion-reduce:transition-none ${
                  isActive ? 'bg-elevated font-semibold text-primary' : 'font-medium text-quiet'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  <Icon name={item.icon} weight={isActive ? 'fill' : 'regular'} size={18} />
                  <span className="truncate">{item.mobileLabel}</span>
                </>
              )}
            </NavLink>
          ))}
        </nav>
      </div>
    </div>
  );
}
