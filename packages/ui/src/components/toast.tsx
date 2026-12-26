'use client';

import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { timings } from '../motion/presets';
import { usePreset } from '../motion/provider';
import { useUiT } from '../i18n/use-ui-t';

export interface ToastInput {
  title: ReactNode;
  description?: ReactNode;
  tone?: 'info' | 'positive' | 'warning' | 'negative';
  /** e.g. Undo. Runs then dismisses. */
  action?: { label: string; onClick: () => void };
  /** ms; default 5000, 10000 for errors and toasts with an action. Infinity keeps it. */
  duration?: number;
}

interface ToastRecord extends ToastInput {
  id: number;
}

let toasts: ToastRecord[] = [];
let seq = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Show a toast. Returns its id. Toasts confirm what happened; they never ask a question. */
export function toast(input: ToastInput): number {
  const id = ++seq;
  toasts = [...toasts.slice(-2), { ...input, id }];
  emit();
  return id;
}
toast.dismiss = (id: number) => {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
};

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const getSnapshot = () => toasts;
const EMPTY: ToastRecord[] = [];
const getServerSnapshot = (): ToastRecord[] => EMPTY;

const icons = {
  info: <Info aria-hidden="true" className="text-accent" />,
  positive: <CheckCircle2 aria-hidden="true" className="text-positive" />,
  warning: <AlertTriangle aria-hidden="true" className="text-warning" />,
  negative: <XCircle aria-hidden="true" className="text-negative" />,
};

/** Mount once in the app shell. Bottom-right on desktop, above the tab bar on phones. F8 focuses it. */
export function Toaster() {
  const list = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const spring = usePreset('smooth');
  const t = useUiT();
  const region = useRef<HTMLOListElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F8') {
        e.preventDefault();
        region.current?.querySelector<HTMLElement>('button')?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <section
      aria-label={t('notifications')}
      className="pointer-events-none fixed inset-x-0 bottom-[calc(72px+env(safe-area-inset-bottom))] z-[60] flex justify-center px-4 md:bottom-6 md:right-6 md:left-auto md:justify-end"
    >
      <ol
        ref={region}
        aria-live="polite"
        className="flex w-full max-w-[380px] flex-col items-stretch gap-2"
      >
        <AnimatePresence initial={false}>
          {list.map((item) => (
            <ToastItem key={item.id} item={item} spring={spring} closeLabel={t('dismiss')} />
          ))}
        </AnimatePresence>
      </ol>
    </section>
  );
}

function ToastItem({
  item,
  spring,
  closeLabel,
}: {
  item: ToastRecord;
  spring: ReturnType<typeof usePreset>;
  closeLabel: string;
}) {
  const paused = useRef(false);
  useEffect(() => {
    // An error or an Undo needs longer to be read and reached.
    const duration = item.duration ?? (item.tone === 'negative' || item.action ? 10000 : 5000);
    if (!Number.isFinite(duration)) return;
    let remaining = duration;
    let last = Date.now();
    const iv = setInterval(() => {
      const now = Date.now();
      if (!paused.current) remaining -= now - last;
      last = now;
      if (remaining <= 0) toast.dismiss(item.id);
    }, 200);
    return () => clearInterval(iv);
  }, [item.id, item.duration, item.tone, item.action]);

  return (
    <m.li
      layout
      initial={{ opacity: 0, y: 16, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.96, transition: timings.fade }}
      transition={spring}
      drag="x"
      dragConstraints={{ left: 0, right: 0 }}
      dragElastic={0.5}
      onDragEnd={(_, info) => Math.abs(info.offset.x) > 80 && toast.dismiss(item.id)}
      onPointerEnter={() => (paused.current = true)}
      onPointerLeave={() => (paused.current = false)}
      onFocus={() => (paused.current = true)}
      onBlur={() => (paused.current = false)}
      onKeyDown={(e) => e.key === 'Escape' && toast.dismiss(item.id)}
      className={cn(
        'material pointer-events-auto flex items-start gap-3 rounded-card border border-border px-4 py-3 text-text shadow-popover [&>svg]:mt-0.5 [&>svg]:size-[18px] [&>svg]:shrink-0',
      )}
    >
      {icons[item.tone ?? 'positive']}
      <div className="min-w-0 flex-1">
        <p className="text-body font-medium">{item.title}</p>
        {item.description && <p className="text-callout text-text-2">{item.description}</p>}
      </div>
      {item.action && (
        <button
          type="button"
          onClick={() => {
            item.action?.onClick();
            toast.dismiss(item.id);
          }}
          className="shrink-0 self-center rounded-control px-2 py-1 text-callout font-semibold text-accent-ink hover:bg-hover"
        >
          {item.action.label}
        </button>
      )}
      <button
        type="button"
        onClick={() => toast.dismiss(item.id)}
        aria-label={closeLabel}
        className="-mr-1 grid size-6 shrink-0 place-items-center rounded-full text-text-2 hover:bg-hover [&_svg]:size-3.5"
      >
        <X aria-hidden="true" />
      </button>
    </m.li>
  );
}
