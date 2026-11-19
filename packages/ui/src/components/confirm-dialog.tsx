'use client';

import { AnimatePresence, m } from 'motion/react';
import { AlertDialog as A } from 'radix-ui';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';
import { MODAL_SCALE } from '../motion/presets';
import { usePreset } from '../motion/provider';
import { useUiT } from '../i18n/use-ui-t';
import { Button } from './button';

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
}

/** Confirmation for consequential actions. Focus starts on Cancel. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  destructive,
  onConfirm,
}: ConfirmDialogProps) {
  const spring = usePreset('smooth');
  const fade = usePreset('fade');
  const t = useUiT();
  return (
    <A.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <A.Portal forceMount>
            <A.Overlay asChild forceMount>
              <m.div
                className="fixed inset-0 z-50 bg-scrim-modal backdrop-blur-[6px]"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={fade}
              />
            </A.Overlay>
            <div className="pointer-events-none fixed inset-0 z-50 grid place-items-center p-6">
              <A.Content asChild forceMount>
                <m.div
                  className="pointer-events-auto w-full max-w-[400px] rounded-sheet border border-border bg-surface p-6 text-text shadow-modal outline-none"
                  initial={{ opacity: 0, scale: MODAL_SCALE }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: MODAL_SCALE }}
                  transition={spring}
                >
                  <A.Title className="text-headline">{title}</A.Title>
                  <A.Description className="mt-2 text-body text-text-2">
                    {description}
                  </A.Description>
                  <div className="mt-6 flex justify-end gap-2">
                    <A.Cancel asChild>
                      <Button variant="secondary">{cancelLabel ?? t('cancel')}</Button>
                    </A.Cancel>
                    <A.Action asChild>
                      <Button
                        variant={destructive ? 'destructive' : 'primary'}
                        className={cn(
                          destructive && 'bg-negative-fill text-on-accent hover:bg-negative-fill',
                        )}
                        onClick={onConfirm}
                      >
                        {confirmLabel}
                      </Button>
                    </A.Action>
                  </div>
                </m.div>
              </A.Content>
            </div>
          </A.Portal>
        )}
      </AnimatePresence>
    </A.Root>
  );
}
