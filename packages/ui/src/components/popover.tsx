'use client';

import { Popover as P } from 'radix-ui';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../lib/cn';

export const Popover = P.Root;
export const PopoverTrigger = P.Trigger;
export const PopoverAnchor = P.Anchor;
export const PopoverClose = P.Close;

export function PopoverContent({
  className,
  children,
  align = 'start',
  sideOffset = 6,
  ...rest
}: ComponentProps<typeof P.Content> & { children: ReactNode }) {
  return (
    <P.Portal>
      <P.Content
        align={align}
        sideOffset={sideOffset}
        collisionPadding={12}
        className={cn(
          'sh-pop z-50 origin-(--radix-popover-content-transform-origin) rounded-card border border-border bg-surface p-3 text-text shadow-popover outline-none',
          className,
        )}
        {...rest}
      >
        {children}
      </P.Content>
    </P.Portal>
  );
}
