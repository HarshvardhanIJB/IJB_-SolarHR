'use client';

import { Tooltip as T } from 'radix-ui';
import { useEffect, type ReactNode } from 'react';
import { cn } from '../lib/cn';

/*
 * Focus alone does not open a tooltip: a sheet or dialog that opens puts focus on a button by itself,
 * and a tap focuses what it touches. Only a key that moves focus counts as the person going there.
 */
const FOCUS_KEYS = new Set([
  'Tab',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
]);
let focusMovedByKey = false;

export const TooltipProvider = ({ children }: { children: ReactNode }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      focusMovedByKey = FOCUS_KEYS.has(e.key);
    };
    const onPointer = () => {
      focusMovedByKey = false;
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPointer, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPointer, true);
    };
  }, []);
  return (
    <T.Provider delayDuration={500} skipDelayDuration={300}>
      {children}
    </T.Provider>
  );
};

export interface TooltipProps {
  content: ReactNode;
  children: ReactNode;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  className?: string | undefined;
}

/**
 * Tooltip: supplementary only. Never the sole home of an action or required information
 * (hover-only actions are not allowed). Opens on hover, and on focus the keyboard moved there.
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
      <T.Trigger
        asChild
        onFocus={(e) => {
          // Radix opens on focus unless the event's default was prevented.
          if (!focusMovedByKey) e.preventDefault();
        }}
      >
        {children}
      </T.Trigger>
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
