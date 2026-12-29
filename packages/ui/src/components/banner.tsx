'use client';

import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';
import { usePreset } from '../motion/provider';
import { useUiT } from '../i18n/use-ui-t';

export interface BannerProps {
  tone?: 'info' | 'positive' | 'warning' | 'negative';
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  onDismiss?: () => void;
  className?: string | undefined;
  show?: boolean;
}

const tones = {
  info: { cls: 'bg-surface-2', icon: <Info aria-hidden="true" className="text-text-2" /> },
  positive: {
    cls: 'bg-positive-soft',
    icon: <CheckCircle2 aria-hidden="true" className="text-positive" />,
  },
  warning: {
    cls: 'bg-warning-soft',
    icon: <AlertTriangle aria-hidden="true" className="text-warning" />,
  },
  negative: {
    cls: 'bg-negative-soft',
    icon: <XCircle aria-hidden="true" className="text-negative" />,
  },
};

/** Inline, page-level message. Persistent until resolved or dismissed. */
export function Banner({
  tone = 'info',
  title,
  children,
  action,
  onDismiss,
  className,
  show = true,
}: BannerProps) {
  const t = useUiT();
  const spring = usePreset('smooth');
  const meta = tones[tone];
  return (
    <AnimatePresence initial={false}>
      {show && (
        <m.div
          role={tone === 'negative' || tone === 'warning' ? 'alert' : 'status'}
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={spring}
          className={cn(
            'flex items-start gap-3 rounded-card px-4 py-3 text-text [&>svg]:mt-0.5 [&>svg]:size-[18px] [&>svg]:shrink-0',
            meta.cls,
            className,
          )}
        >
          {meta.icon}
          <div className="min-w-0 flex-1">
            <p className="text-body font-medium">{title}</p>
            {children && <div className="mt-0.5 text-callout text-text">{children}</div>}
          </div>
          {action && <div className="shrink-0 self-center">{action}</div>}
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label={t('dismiss')}
              className="-mr-1 grid size-7 shrink-0 place-items-center rounded-control text-text-2 hover:bg-hover [&_svg]:size-4"
            >
              <X aria-hidden="true" />
            </button>
          )}
        </m.div>
      )}
    </AnimatePresence>
  );
}
