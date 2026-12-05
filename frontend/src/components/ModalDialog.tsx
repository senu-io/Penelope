import { useEffect, useId, type ReactNode } from 'react';
import { Icon } from './Icon';

interface ModalDialogProps {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  maxWidthClass?: string;
  printable?: boolean;
  children: ReactNode;
}

export function ModalDialog({
  open,
  title,
  subtitle,
  onClose,
  maxWidthClass = 'max-w-lg',
  printable = false,
  children,
}: ModalDialogProps) {
  const titleId = useId();

  useEffect(() => {
    if (!open) {
      return;
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 ${
        printable ? 'print-modal-root' : ''
      }`.trim()}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`flex max-h-[90dvh] w-full flex-col rounded-panel border border-line bg-surface text-primary shadow-sm ${maxWidthClass} ${
          printable ? 'print-modal-panel' : ''
        }`.trim()}
      >
        <div
          className={`flex items-start justify-between gap-3 border-b border-line px-5 py-4 ${
            printable ? 'app-chrome' : ''
          }`.trim()}
        >
          <div className="min-w-0">
            <h2 id={titleId} className="text-base font-semibold text-primary">
              {title}
            </h2>
            {subtitle && <p className="mt-0.5 text-xs text-quiet">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="rounded-control p-1 text-quiet hover:bg-elevated hover:text-primary transition-colors duration-150 motion-reduce:transition-none"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className={`overflow-y-auto px-5 py-4 ${printable ? 'print-modal-body' : ''}`.trim()}>
          {children}
        </div>
      </div>
    </div>
  );
}
