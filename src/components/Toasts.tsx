import { X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import './Toasts.css';

/**
 * Messages about something the listener just did (a refused request, a track
 * added) float over the page, so they are seen wherever the listener has
 * scrolled to. Warnings keep the look of the old inline notice.
 */
export type ToastTone = 'warning' | 'info';
type Show = (message: string, tone?: ToastTone) => void;

interface Toast {
  id: number;
  message: string;
  tone: ToastTone;
}

/** How long a toast stays while the pointer or focus isn't on it. */
const SHOW_MS: Record<ToastTone, number> = { warning: 10_000, info: 5_000 };

const ToastContext = createContext<Show | null>(null);

export function useToast(): Show {
  const show = useContext(ToastContext);
  if (!show) throw new Error('useToast needs a ToastProvider above it');
  return show;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(0);

  const dismiss = useCallback((id: number) => setToasts((all) => all.filter((toast) => toast.id !== id)), []);
  const show = useCallback<Show>((message, tone = 'warning') => {
    const id = ++nextId.current;
    // The same message again replaces the old one instead of stacking up.
    setToasts((all) => [...all.filter((toast) => toast.message !== message), { id, message, tone }].slice(-3));
  }, []);

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="toasts">
        {toasts.map((toast) => (
          <ToastItem key={toast.id} toast={toast} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

function ToastItem({ toast, onDismiss }: { toast: Toast; onDismiss: (id: number) => void }) {
  // Holding the pointer or focus on a toast keeps it, so a long message can be read.
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (held) return;
    const timer = window.setTimeout(() => onDismiss(toast.id), SHOW_MS[toast.tone]);
    return () => window.clearTimeout(timer);
  }, [held, toast.id, toast.tone, onDismiss]);

  return (
    <div
      className={`toast toast-${toast.tone}`}
      role={toast.tone === 'warning' ? 'alert' : 'status'}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <span>{toast.message}</span>
      <button type="button" aria-label="Dismiss" onClick={() => onDismiss(toast.id)}>
        <X size={14} />
      </button>
    </div>
  );
}
