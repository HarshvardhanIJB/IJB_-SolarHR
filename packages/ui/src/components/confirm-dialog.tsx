'use client';

import { AnimatePresence, m } from 'motion/react';
import { AlertDialog as A } from 'radix-ui';
import { useRef, type ReactNode } from 'react';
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
  /**
   * Give this when confirming starts a request. The dialog then stays open, so close it through
   * `open` when the request succeeds; while true, nothing can be sent twice or dismissed.
   */
  confirmLoading?: boolean;
  /** Figures to check before agreeing. This slot is silent: a failure reason goes in `error`. */
  children?: ReactNode;
  /** Why the last try failed. It is announced as an alert. */
  error?: ReactNode;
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
  confirmLoading,
  children,
  error,
}: ConfirmDialogProps) {
  const spring = usePreset('smooth');
  const fade = usePreset('fade');
  const t = useUiT();
  // There is no trigger for Radix to return to (the caller owns `open`), so remember who had focus.
  const opener = useRef<HTMLElement | null>(null);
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
              <A.Content
                asChild
                forceMount
                onEscapeKeyDown={(e) => confirmLoading && e.preventDefault()}
                // Runs before the dialog moves focus to Cancel.
                onOpenAutoFocus={() => {
                  opener.current = document.activeElement as HTMLElement | null;
                }}
                onCloseAutoFocus={(e) => {
                  e.preventDefault();
                  const at = document.activeElement;
                  // Focus sent somewhere else on purpose stays there.
                  const lost =
                    !at || at === document.body || (e.target as HTMLElement).contains(at);
                  if (lost && opener.current?.isConnected) opener.current.focus();
                  opener.current = null;
                }}
              >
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
                  {children && <div className="mt-4">{children}</div>}
                  {error && (
                    <div role="alert" className="mt-4 text-callout text-negative-ink">
                      {error}
                    </div>
                  )}
                  <div className="mt-6 flex justify-end gap-2">
                    <A.Cancel asChild>
                      <Button variant="secondary" disabled={confirmLoading}>
                        {cancelLabel ?? t('cancel')}
                      </Button>
                    </A.Cancel>
                    <A.Action asChild>
                      <Button
                        variant={destructive ? 'destructive' : 'primary'}
                        className={cn(
                          destructive && 'bg-negative-fill text-on-accent hover:bg-negative-fill',
                        )}
                        loading={confirmLoading ?? false}
                        onClick={(e) => {
                          // Stops the dialog closing itself before the request has answered.
                          if (confirmLoading !== undefined) e.preventDefault();
                          onConfirm();
                        }}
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
