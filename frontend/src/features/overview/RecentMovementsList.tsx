import { Link } from 'react-router-dom';
import { Icon, type IconName } from '../../components/Icon';
import { formatAbsoluteTime, formatRelativeTime, formatSignedDelta } from '../../lib/format';
import type { LedgerEntryItem, MovementType } from '../../lib/types';

interface RecentMovementsListProps {
  items: LedgerEntryItem[];
}

const MOVEMENT_META: Record<MovementType, { icon: IconName; label: string; className: string }> = {
  receive: { icon: 'arrow-down-left', label: 'Receive', className: 'text-state-good' },
  dispatch: { icon: 'arrow-up-right', label: 'Dispatch', className: 'text-primary' },
  cycle_count: { icon: 'arrows-clockwise', label: 'Cycle count', className: 'text-quiet' },
  damage: { icon: 'warning', label: 'Damage', className: 'text-state-critical' },
  initial: { icon: 'package', label: 'Initial', className: 'text-quiet' },
};

export function RecentMovementsList({ items }: RecentMovementsListProps) {
  const recent = items.slice(0, 10);

  return (
    <section
      aria-label="Recent movements"
      className="rounded-panel border border-line bg-surface"
    >
      <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3.5 sm:px-5">
        <div>
          <h2 className="text-base font-semibold text-primary">Recent movements</h2>
          <p className="mt-0.5 text-xs text-quiet">Latest recorded ledger activity</p>
        </div>
        <Link
          to="/ledger"
          className="text-xs font-medium text-primary underline-offset-2 hover:underline"
        >
          View full ledger
        </Link>
      </div>

      {recent.length === 0 ? (
        <p className="px-4 py-6 text-sm text-quiet sm:px-5">No stock movements recorded yet.</p>
      ) : (
        <ul className="divide-y divide-line px-4 sm:px-5">
          {recent.map((entry) => {
            const meta = MOVEMENT_META[entry.movement_type];
            const deltaNum = Number(entry.delta);
            const deltaClass =
              deltaNum > 0
                ? 'text-state-good'
                : entry.movement_type === 'damage'
                  ? 'text-state-critical'
                  : 'text-primary';

            return (
              <li
                key={entry.id}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 py-3"
              >
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
                  <span
                    className={`inline-flex w-24 shrink-0 items-center gap-1.5 text-xs font-medium ${meta.className}`}
                  >
                    <Icon name={meta.icon} size={14} />
                    {meta.label}
                  </span>
                  <Link
                    to={`/catalog?sku=${encodeURIComponent(entry.sku)}`}
                    className="font-mono text-xs font-medium text-primary underline-offset-2 hover:underline"
                  >
                    {entry.sku}
                  </Link>
                  <span
                    className="min-w-0 truncate text-sm text-primary"
                    title={entry.product_name}
                  >
                    {entry.product_name}
                  </span>
                  {entry.reference_code && (
                    <span className="font-mono text-xs text-quiet">{entry.reference_code}</span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-4">
                  <span className={`font-mono text-sm font-medium tabular-nums ${deltaClass}`}>
                    {formatSignedDelta(entry.delta)} {entry.base_unit}
                  </span>
                  <time
                    dateTime={entry.created_at}
                    title={formatAbsoluteTime(entry.created_at)}
                    className="w-24 text-right text-xs tabular-nums text-quiet"
                  >
                    {formatRelativeTime(entry.created_at)}
                  </time>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
