'use client';

import { Card, FadeRise, cn } from '@solarhr/ui';
import type { ReactNode } from 'react';

export interface AuthFrameProps {
  title: string;
  subtitle?: ReactNode;
  children: ReactNode;
  /** Quiet links under the form (forgot password, other sign-in). */
  footer?: ReactNode;
  /** Large type, no card: the candidate portal on a phone. */
  variant?: 'card' | 'portal';
  /** Changes on each step so the content re-enters with the page motion. */
  stepKey?: string;
}

/**
 * The column every pre-sign-in screen sits in, inside `PortalShell`: title, one sentence, the form,
 * a footer for secondary links. One primary action per screen lives in `children`.
 */
export function AuthFrame({
  title,
  subtitle,
  children,
  footer,
  variant = 'card',
  stepKey,
}: AuthFrameProps) {
  const portal = variant === 'portal';
  return (
    <FadeRise key={stepKey} className="mx-auto flex w-full max-w-md flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h1 className={cn(portal ? 'text-title-1 md:text-display' : 'text-title-1')}>{title}</h1>
        {subtitle && (
          <p
            className={cn(
              'text-text-2',
              portal ? 'text-pretty text-headline font-normal' : 'text-body',
            )}
          >
            {subtitle}
          </p>
        )}
      </header>
      {portal ? (
        <div className="flex flex-col gap-6">{children}</div>
      ) : (
        <Card padding="none" className="flex flex-col gap-5 p-4 sm:p-6">
          {children}
        </Card>
      )}
      {footer && (
        // Footer links are the ways out on a phone: each is at least 44 px tall.
        <div className="flex flex-col gap-2 text-callout [&_a]:min-h-[44px] [&_button]:min-h-[44px]">
          {footer}
        </div>
      )}
    </FadeRise>
  );
}
