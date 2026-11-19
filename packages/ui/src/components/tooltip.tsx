'use client';

import { Tooltip as T } from 'radix-ui';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

export const TooltipProvider = ({ children }: { children: ReactNode }) => (
  <T.Provider delayDuration={500} skipDelayDuration={300}>
    {children}
  </T.Provider>
);

export interface TooltipProps {
  content: ReactNode;
  children: ReactNode;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  className?: string | undefined;
}

/**
 * Tooltip: supplementary only. Never the sole home of an action or required information
 * (hover-only actions are not allowed). Opens on hover and keyboard focus.
 */
export function Tooltip({
  content,
  children,
  side = 'top',
  align = 'center',
  className,
}: TooltipProps) {
  return (
    <T.Root>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          className={cn(
            'sh-tip z-50 max-w-72 origin-(--radix-tooltip-content-transform-origin) rounded-control bg-text px-2.5 py-1.5 text-callout text-bg shadow-popover',
            className,
          )}
        >
          {content}
        </T.Content>
      </T.Portal>
    </T.Root>
  );
}
