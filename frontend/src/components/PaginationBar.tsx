import { Icon } from './Icon';

interface PaginationBarProps {
  total: number;
  limit: number;
  offset: number;
  onOffsetChange: (nextOffset: number) => void;
  disabled?: boolean;
}

export function PaginationBar({
  total,
  limit,
  offset,
  onOffsetChange,
  disabled = false,
}: PaginationBarProps) {
  const start = total === 0 ? 0 : offset + 1;
  const end = Math.min(offset + limit, total);
  const canPrev = !disabled && offset > 0;
  const canNext = !disabled && offset + limit < total;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3 sm:px-5">
      <p className="font-mono text-xs tabular-nums text-quiet">
        {total === 0 ? 'Showing 0 of 0' : `Showing ${start}-${end} of ${total}`}
      </p>

      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={!canPrev}
          onClick={() => onOffsetChange(Math.max(0, offset - limit))}
          className="inline-flex items-center gap-1 rounded-control border border-line bg-page px-2.5 py-1.5 text-xs font-medium text-primary hover:bg-elevated disabled:opacity-45 transition-colors duration-150 motion-reduce:transition-none"
        >
          <Icon name="caret-left" size={13} />
          <span>Previous</span>
        </button>
        <button
          type="button"
          disabled={!canNext}
          onClick={() => onOffsetChange(offset + limit)}
          className="inline-flex items-center gap-1 rounded-control border border-line bg-page px-2.5 py-1.5 text-xs font-medium text-primary hover:bg-elevated disabled:opacity-45 transition-colors duration-150 motion-reduce:transition-none"
        >
          <span>Next</span>
          <Icon name="caret-right" size={13} />
        </button>
      </div>
    </div>
  );
}
