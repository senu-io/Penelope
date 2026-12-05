import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Icon, type IconName } from './Icon';

export type ToastTone = 'neutral' | 'good' | 'warning' | 'critical';

export interface ToastOptions {
  message: string;
  tone?: ToastTone;
  durationMs?: number;
}

interface ActiveToast {
  id: number;
  message: string;
  tone: ToastTone;
}

interface ToastContextValue {
  showToast: (options: ToastOptions) => void;
  dismissToast: () => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const TONE_ICON: Record<ToastTone, { name: IconName; className: string }> = {
  neutral: { name: 'info', className: 'text-quiet' },
  good: { name: 'check-circle', className: 'text-state-good' },
  warning: { name: 'warning', className: 'text-state-warning' },
  critical: { name: 'warning-octagon', className: 'text-state-critical' },
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ActiveToast | null>(null);
  const timerRef = useRef<number | null>(null);
  const nextIdRef = useRef(1);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const dismissToast = useCallback(() => {
    clearTimer();
    setToast(null);
  }, [clearTimer]);

  const showToast = useCallback(
    ({ message, tone = 'neutral', durationMs = 4000 }: ToastOptions) => {
      clearTimer();
      const id = nextIdRef.current++;
      setToast({ id, message, tone });
      if (durationMs > 0) {
        timerRef.current = window.setTimeout(() => {
          setToast((current) => (current?.id === id ? null : current));
          timerRef.current = null;
        }, durationMs);
      }
    },
    [clearTimer],
  );

  useEffect(() => clearTimer, [clearTimer]);

  const iconMeta = toast ? TONE_ICON[toast.tone] : null;

  return (
    <ToastContext.Provider value={{ showToast, dismissToast }}>
      {children}
      <div className="pointer-events-none fixed bottom-20 right-4 z-40 sm:bottom-5 sm:right-5">
        {toast && iconMeta && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-auto flex max-w-sm items-start gap-2.5 rounded-panel border border-line bg-surface px-3.5 py-2.5 text-sm text-primary shadow-sm"
          >
            <Icon name={iconMeta.name} size={16} className={`mt-0.5 ${iconMeta.className}`} />
            <p className="flex-1 leading-snug">{toast.message}</p>
            <button
              type="button"
              onClick={dismissToast}
              aria-label="Dismiss notification"
              className="rounded-control p-1 text-quiet hover:bg-elevated hover:text-primary transition-colors duration-150 motion-reduce:transition-none"
            >
              <Icon name="x" size={14} />
            </button>
          </div>
        )}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within ToastProvider');
  }
  return ctx;
}
