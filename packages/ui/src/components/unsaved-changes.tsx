'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useUiT } from '../i18n/use-ui-t';
import { addLeaveGuard, announceLeaveAsked, inAppDestination } from '../lib/unsaved-changes';
import { ConfirmDialog } from './confirm-dialog';

export interface UnsavedChangesGuard {
  /** Render this once in the form. It is the "Leave without saving?" dialog. */
  dialog: ReactNode;
  /** Run something that would drop the changes (close, cancel, `router.push`), asking first. */
  confirmLeave: (proceed: () => void) => void;
}

/**
 * Keeps a half-filled form from being lost.
 *
 * ```tsx
 * const { dialog, confirmLeave } = useUnsavedChangesGuard(isDirty);
 * return (
 *   <form>
 *     …
 *     <Button onClick={() => confirmLeave(() => router.back())}>{t('cancel')}</Button>
 *     {dialog}
 *   </form>
 * );
 * ```
 *
 * While `dirty`: reload, tab close and links to other sites get the browser's own warning; links
 * inside the app and the shell's navigation shortcuts open the dialog. Set `dirty` to false before
 * navigating away after a save.
 *
 * Not covered: the browser's Back and Forward buttons (the App Router gives no way to hold them),
 * and `router.push` in feature code unless it goes through `confirmLeave` or `requestLeave`. For a
 * form inside a dialog or sheet, call `confirmLeave` when it is asked to close.
 */
export function useUnsavedChangesGuard(dirty: boolean): UnsavedChangesGuard {
  const t = useUiT();
  const router = useRouter();
  const [pending, setPending] = useState<(() => void) | null>(null);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  // Set once the person agrees to leave, so a full page load does not ask a second time.
  const leaving = useRef(false);

  const ask = useCallback((proceed: () => void) => {
    announceLeaveAsked();
    setPending(() => proceed);
  }, []);
  const confirmLeave = useCallback(
    (proceed: () => void) => (dirtyRef.current ? ask(proceed) : proceed()),
    [ask],
  );

  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      if (leaving.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    // Capture on window: this runs before the link's own handler starts the navigation.
    const onClick = (e: MouseEvent) => {
      const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
      if (!(a instanceof HTMLAnchorElement)) return;
      const to = inAppDestination(
        e,
        { href: a.href, target: a.target, download: a.hasAttribute('download') },
        window.location.href,
      );
      if (to === null) return;
      e.preventDefault();
      e.stopPropagation();
      ask(() => router.push(to));
    };
    // Typing again means the person is still here: warn once more from now on.
    const onInput = () => {
      leaving.current = false;
    };
    const remove = addLeaveGuard(ask);
    window.addEventListener('input', onInput, true);
    window.addEventListener('beforeunload', onUnload);
    window.addEventListener('click', onClick, true);
    return () => {
      remove();
      window.removeEventListener('input', onInput, true);
      window.removeEventListener('beforeunload', onUnload);
      window.removeEventListener('click', onClick, true);
    };
  }, [dirty, ask, router]);

  const dialog = (
    <ConfirmDialog
      open={pending !== null}
      onOpenChange={(open) => !open && setPending(null)}
      title={t('unsaved.title')}
      description={t('unsaved.description')}
      confirmLabel={t('unsaved.leave')}
      cancelLabel={t('unsaved.stay')}
      destructive
      onConfirm={() => {
        leaving.current = true;
        pending?.();
      }}
    />
  );

  return { dialog, confirmLeave };
}
