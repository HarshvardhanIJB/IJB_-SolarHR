'use client';

import { Button, Dialog, DialogContent, toast } from '@solarhr/ui';
import { Printer, ScanEye } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef } from 'react';
import { trpc } from '../../trpc/client';

/*
 * A copy with identifiers in full: the server draws it when asked and keeps none. It is shown in a
 * frame that runs no script, and printed or saved as PDF from the browser.
 */

/** A page the server drew, shown to be printed. */
export function CopyDialog({
  copy,
  onClose,
  note,
}: {
  copy: { html: string; title: string } | undefined;
  onClose: () => void;
  /** What the dialog says about the page; left out, the note about numbers in full. */
  note?: string;
}) {
  const t = useTranslations('payDocuments.fullCopy');
  const frame = useRef<HTMLIFrameElement>(null);
  return (
    <Dialog open={copy !== undefined} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={copy?.title ?? t('open')}
        description={note ?? t('note')}
        size="lg"
        footer={
          <>
            <Button onClick={onClose}>{t('close')}</Button>
            <Button
              variant="primary"
              leading={<Printer />}
              onClick={() => frame.current?.contentWindow?.print()}
            >
              {t('print')}
            </Button>
          </>
        }
      >
        {copy && (
          <iframe
            ref={frame}
            title={copy.title}
            // Same origin and dialogs only, so that the print button works; never scripts.
            sandbox="allow-same-origin allow-modals"
            srcDoc={copy.html}
            className="h-[60vh] w-full rounded-card border border-border"
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

export function FullPayslip({ slipId }: { slipId: string }) {
  const t = useTranslations('payDocuments.fullCopy');
  const copy = trpc.payrollOutputs.slips.fullCopy.useMutation({
    // Held only while it is on screen.
    gcTime: 0,
    onError: () => toast({ title: t('failed'), tone: 'negative' }),
  });
  return (
    <>
      <Button
        leading={<ScanEye />}
        loading={copy.isPending}
        onClick={() => copy.mutate({ slipId })}
        data-testid="slip-full-copy"
      >
        {t('open')}
      </Button>
      <CopyDialog copy={copy.data} onClose={() => copy.reset()} />
    </>
  );
}

/** Offered only where the layout prints a number in full and this reader may see it. */
export function FullStatement({ id, reason }: { id: string; reason?: string | null }) {
  const t = useTranslations('payDocuments.fullCopy');
  const offered = trpc.settlements.statement.fullCopyOffered.useQuery({ id }, { retry: false });
  const copy = trpc.settlements.statement.fullCopy.useMutation({
    gcTime: 0,
    onError: () => toast({ title: t('failed'), tone: 'negative' }),
  });
  if (!offered.data) return null;
  return (
    <>
      <Button
        leading={<ScanEye />}
        loading={copy.isPending}
        // Payroll gives a reason first, as for the stored copy; the person themself does not.
        disabled={reason === null}
        onClick={() => copy.mutate({ id, ...(reason ? { reason } : {}) })}
        data-testid="statement-full-copy"
      >
        {t('open')}
      </Button>
      <CopyDialog copy={copy.data} onClose={() => copy.reset()} />
    </>
  );
}
