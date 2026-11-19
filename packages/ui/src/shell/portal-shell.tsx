'use client';

import type { ReactNode } from 'react';
import { cn } from '../lib/cn';
import { Logo } from './logo';
import { Toaster } from '../components/toast';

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
 * reading width, large type. Same tokens as the HR app.
 */
export function PortalShell({ orgName, actions, children, progress, className }: PortalShellProps) {
  return (
    <div className="flex min-h-dvh flex-col bg-bg text-text">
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
          <div aria-hidden="true" className="h-0.5 w-full bg-transparent">
            <div
              className="h-full w-full origin-left bg-accent-fill transition-transform duration-500 ease-gentle"
              style={{ transform: `scaleX(${progress})` }}
            />
          </div>
        )}
      </header>
      <main
        id="main"
        className={cn(
          'mx-auto w-full max-w-(--container-reading) flex-1 px-4 py-8 md:py-14',
          className,
        )}
      >
        {children}
      </main>
      <Toaster />
    </div>
  );
}
