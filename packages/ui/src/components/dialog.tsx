'use client';

import { X } from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { Dialog as D } from 'radix-ui';
import { createContext, useContext, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { useControllableState } from '../lib/use-controllable';
import { MODAL_SCALE } from '../motion/presets';
import { usePreset } from '../motion/provider';
import { useUiT } from '../i18n/use-ui-t';
import { IconButton } from './button';

const OpenContext = createContext(false);

export interface DialogProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

/** Modal dialog. Scales from 0.96 with fade; background blurs. Never stack a modal on a modal. */
export function Dialog({ open, defaultOpen = false, onOpenChange, children }: DialogProps) {
  const [isOpen, setOpen] = useControllableState(open, defaultOpen, onOpenChange);
  return (
    <D.Root open={isOpen} onOpenChange={setOpen}>
      <OpenContext.Provider value={isOpen}>{children}</OpenContext.Provider>
    </D.Root>
  );
}

export const DialogTrigger = D.Trigger;
export const DialogClose = D.Close;

export interface DialogContentProps {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Footer actions, right-aligned. One primary at most. */
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  className?: string | undefined;
  /** Hide the title visually (still announced). */
  hideTitle?: boolean;
}

const widths = { sm: 'max-w-[400px]', md: 'max-w-[560px]', lg: 'max-w-[760px]' };

export function DialogContent({
  title,
  description,
  children,
  footer,
  size = 'md',
  className,
  hideTitle,
}: DialogContentProps) {
  const open = useContext(OpenContext);
  const spring = usePreset('smooth');
  const fade = usePreset('fade');
  const t = useUiT();
  return (
    <AnimatePresence>
      {open && (
        <D.Portal forceMount>
          <D.Overlay asChild forceMount>
            <m.div
              className="fixed inset-0 z-50 bg-scrim-modal backdrop-blur-[6px]"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={fade}
            />
          </D.Overlay>
          <div className="pointer-events-none fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-6">
            {/* Without a description nothing is referenced: the title is already the name. */}
            <D.Content
              asChild
              forceMount
              {...(description ? {} : { 'aria-describedby': undefined })}
            >
              <m.div
                className={cn(
                  'pointer-events-auto relative flex max-h-[min(88dvh,800px)] w-full flex-col overflow-hidden rounded-t-sheet border border-border bg-surface text-text shadow-modal outline-none sm:rounded-sheet',
                  widths[size],
                  className,
                )}
                initial={{ opacity: 0, scale: MODAL_SCALE }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: MODAL_SCALE }}
                transition={spring}
              >
                <header
                  className={cn('flex items-start gap-4 px-6 pb-2 pt-5', hideTitle && 'sr-only')}
                >
                  <div className="min-w-0 flex-1">
                    <D.Title className="text-headline">{title}</D.Title>
                    {description && (
                      <D.Description className="mt-1 text-pretty text-callout text-text-2">
                        {description}
                      </D.Description>
                    )}
                  </div>
                  <D.Close asChild>
                    <IconButton
                      label={t('close')}
                      icon={<X />}
                      size="sm"
                      className="-mr-2 -mt-1"
                      tooltip={false}
                    />
                  </D.Close>
                </header>
                {!description && <D.Description className="sr-only">{title}</D.Description>}
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-3">
                  {children}
                </div>
                {footer && (
                  <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-6 py-4">
                    {footer}
                  </footer>
                )}
              </m.div>
            </D.Content>
          </div>
        </D.Portal>
      )}
    </AnimatePresence>
  );
}
