'use client';

import { X } from 'lucide-react';
import { AnimatePresence, m, type PanInfo } from 'motion/react';
import { Dialog as D } from 'radix-ui';
import { createContext, useContext, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { useControllableState } from '../lib/use-controllable';
import { useIsPhone } from '../lib/use-media-query';
import { usePreset } from '../motion/provider';
import { useUiT } from '../i18n/use-ui-t';
import { IconButton } from './button';

const SheetCtx = createContext<{ open: boolean; setOpen: (o: boolean) => void }>({
  open: false,
  setOpen: () => {},
});

export interface SheetProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

/**
 * Sheet: an opaque drawer against the right edge; slides in with the page dimming 8%, swipe or Esc
 * to dismiss. On phones it takes the whole screen and rises from the bottom.
 */
export function Sheet({ open, defaultOpen = false, onOpenChange, children }: SheetProps) {
  const [isOpen, setOpen] = useControllableState(open, defaultOpen, onOpenChange);
  return (
    <D.Root open={isOpen} onOpenChange={setOpen}>
      <SheetCtx.Provider value={{ open: isOpen, setOpen }}>{children}</SheetCtx.Provider>
    </D.Root>
  );
}

export const SheetTrigger = D.Trigger;
export const SheetClose = D.Close;

export type SheetSize = 'sm' | 'md' | 'lg' | 'xl';

const sizes: Record<SheetSize, string> = {
  sm: 'max-w-[400px]',
  md: 'max-w-[480px]',
  lg: 'max-w-[640px]',
  xl: 'max-w-[800px]',
};

export interface SheetContentProps {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  /** Extra header content (e.g. actions) shown before the close button. */
  actions?: ReactNode;
  /** Older name for the width: 440 or 640 px. `size` wins when both are given. */
  width?: 'md' | 'lg';
  /** 400, 480, 640 or 800 px. Full screen on phones whatever the size. */
  size?: SheetSize;
  className?: string | undefined;
}

export function SheetContent({
  title,
  description,
  children,
  footer,
  actions,
  width = 'md',
  size,
  className,
}: SheetContentProps) {
  const { open, setOpen } = useContext(SheetCtx);
  const phone = useIsPhone();
  const spring = usePreset('smooth');
  const fade = usePreset('fade');
  const t = useUiT();

  const onDragEnd = (_: unknown, info: PanInfo) => {
    const dist = phone ? info.offset.y : info.offset.x;
    const vel = phone ? info.velocity.y : info.velocity.x;
    if (dist > 120 || vel > 600) setOpen(false);
  };

  const hidden = phone ? { y: '100%' } : { x: '100%' };
  const shown = phone ? { y: 0 } : { x: 0 };

  return (
    <AnimatePresence>
      {open && (
        <D.Portal forceMount>
          <D.Overlay asChild forceMount>
            <m.div
              className="fixed inset-0 z-40 bg-scrim"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={fade}
            />
          </D.Overlay>
          <D.Content asChild forceMount>
            <m.div
              className={cn(
                'material fixed z-50 flex flex-col border-border text-text shadow-modal outline-none',
                phone
                  ? 'inset-0 pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]'
                  : 'inset-y-0 right-0 w-full border-l',
                !phone && (size ? sizes[size] : width === 'lg' ? 'max-w-[640px]' : 'max-w-[440px]'),
                className,
              )}
              initial={hidden}
              animate={shown}
              exit={hidden}
              transition={spring}
              drag={phone ? 'y' : 'x'}
              dragConstraints={{ top: 0, left: 0, right: 0, bottom: 0 }}
              dragElastic={{ top: 0, left: 0, right: 0.6, bottom: 0.6 }}
              dragListener
              onDragEnd={onDragEnd}
            >
              {phone && (
                <div
                  aria-hidden="true"
                  className="mx-auto mt-2 h-1 w-9 rounded-full bg-border-strong"
                />
              )}
              <header className="flex items-start gap-3 px-5 pb-3 pt-4">
                <div className="min-w-0 flex-1">
                  <D.Title className="truncate text-headline">{title}</D.Title>
                  {description ? (
                    <D.Description className="mt-0.5 text-callout text-text-2">
                      {description}
                    </D.Description>
                  ) : (
                    <D.Description className="sr-only">{title}</D.Description>
                  )}
                </div>
                {actions}
                <D.Close asChild>
                  <IconButton
                    label={t('close')}
                    shortcut="esc"
                    icon={<X />}
                    size="sm"
                    className="-mr-1.5"
                  />
                </D.Close>
              </header>
              <div
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5"
                onPointerDown={(e) => e.stopPropagation()}
              >
                {children}
              </div>
              {footer && (
                <footer className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
                  {footer}
                </footer>
              )}
            </m.div>
          </D.Content>
        </D.Portal>
      )}
    </AnimatePresence>
  );
}
