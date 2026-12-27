'use client';

import { Banner, Button, Page, PageHeader, Skeleton, toast } from '@solarhr/ui';
import { Download, Printer } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { PayslipSheet } from './payslip-sheet';
import { FullPayslip } from '../pay-documents/full-copy';
import { PagePreview } from '../pay-documents/preview';
import { saveLink, useErrorText, useMonthLabel } from './hooks';

/** One payslip: on screen, to print, to download. Opening is audited. `back` says where it was opened from. */
export function SlipPage({
  slipId,
  back,
}: {
  slipId: string;
  back: { href: string; label: string };
}) {
  const t = useTranslations('payrollOutputs.slip');
  const errorText = useErrorText();
  const month = useMonthLabel();
  const slip = trpc.payrollOutputs.slips.open.useQuery(
    { slipId },
    { retry: false, staleTime: Infinity, refetchOnWindowFocus: false },
  );
  const download = trpc.payrollOutputs.slips.download.useMutation({
    onSuccess: (link) => saveLink(link.url, link.fileName),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const data = slip.data;
  const paper = useRef<HTMLIFrameElement>(null);
  return (
    <Page width="content">
      <PageHeader
        back={back}
        title={
          data
            ? t(data.afterExit ? 'titleAdvice' : 'title', { month: month(data.period.from, true) })
            : t('payslip')
        }
        subtitle={data?.employee.name}
        actions={
          data ? (
            <>
              <Button
                leading={<Download />}
                loading={download.isPending}
                disabled={!data.hasFile}
                onClick={() => download.mutate({ slipId })}
                data-testid="slip-download"
              >
                {t('download')}
              </Button>
              {data.fullCopy && <FullPayslip slipId={slipId} />}
              <Button
                variant="primary"
                leading={<Printer />}
                // A company's own slip prints as the page on screen; the standard one as before.
                onClick={() =>
                  data.paper ? paper.current?.contentWindow?.print() : window.print()
                }
              >
                {t('print')}
              </Button>
            </>
          ) : undefined
        }
      />
      {slip.isLoading && <Skeleton className="h-96" rounded="card" />}
      {slip.isError && <LoadError query={slip} title={errorText(slip.error)} />}
      {data && !data.hasFile && <Banner tone="info" title={t('fileComing')} />}
      {data && (
        <div className="mx-auto max-w-[820px]">
          {data.paper ? (
            <PagePreview
              html={data.paper}
              landscape={false}
              page="A4"
              frameRef={paper}
              testId="payslip-paper"
            />
          ) : (
            <PayslipSheet slip={data} />
          )}
        </div>
      )}
    </Page>
  );
}
