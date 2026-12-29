'use client';

import type { ReactNode } from 'react';
import { cn } from '../lib/cn';
import { useUiT } from '../i18n/use-ui-t';
import { Logo } from './logo';
import { Toaster } from '../components/toast';
import { useBodyRegister } from './use-body-register';

export interface PortalShellProps {
  /** Organisation name shown beside the mark. */
  orgName: string;
  /** Right side of the header (e.g. help link, save-and-exit). */
  actions?: ReactNode;
  children: ReactNode;
  /** Thin progress line under the header, 0–1. */
  progress?: number;
  className?: string | undefined;
}

/**
 * Lighter chrome for the `candidate` and `careers` areas: no sidebar, a quiet header, generous
 * reading width, the personal register. Same tokens as the HR app.
 */
export function PortalShell({ orgName, actions, children, progress, className }: PortalShellProps) {
  const t = useUiT();
  useBodyRegister('personal');
  return (
    <div data-register="personal" className="flex min-h-dvh flex-col bg-bg text-text">
      <a
        href="#main"
        className="sr-only z-[100] rounded-control bg-surface px-3 py-2 shadow-popover focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        {t('shell.skipToContent')}
      </a>
      <header
        data-sh-chrome
        style={{ viewTransitionName: 'sh-topbar' }}
        className="material sticky top-0 z-20 border-b border-border"
      >
        <div className="mx-auto flex h-16 max-w-(--container-content) items-center gap-3 px-4 md:px-8">
          <Logo label={orgName} />
          <div className="ml-auto flex items-center gap-2">{actions}</div>
        </div>
        {progress !== undefined && (
          <div
            role="progressbar"
            aria-label={t('shell.progress')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
            className="h-[3px] w-full bg-surface-3"
          >
            <div
              className="h-full w-full origin-left bg-signal transition-transform duration-500 ease-gentle"
              style={{ transform: `scaleX(${progress})` }}
            />
          </div>
        )}
      </header>
      <main
        id="main"
        tabIndex={-1}
        className={cn(
          'mx-auto w-full max-w-(--container-reading) flex-1 px-4 py-8 outline-none md:py-14',
          className,
        )}
      >
        {children}
      </main>
      <Toaster />
    </div>
  );
}
