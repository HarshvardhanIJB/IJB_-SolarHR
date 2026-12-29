'use client';

import { Banner, Button, LoadingRegion, Page, PageHeader, Skeleton, toast } from '@solarhr/ui';
import { Download, Printer } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef, type ReactNode } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { PayslipSheet } from './payslip-sheet';
import { FullPayslip } from '../pay-documents/full-copy';
import { PagePreview } from '../pay-documents/preview';
import {
  saveLink,
  useDayLabel,
  useErrorText,
  useMoney,
  useMonthLabel,
  type SlipView,
} from './hooks';

/**
 * One payslip: on screen, to print, to download. Opening is audited. `back` says where it was opened
 * from. `personal` is a person reading their own: what they were paid first, then the paper copy.
 */
export function SlipPage({
  slipId,
  back,
  register = 'operational',
}: {
  slipId: string;
  back: { href: string; label: string };
  register?: 'operational' | 'personal';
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
  const personal = register === 'personal';
  const actions = data && (
    <>
      <Button
        variant={personal ? 'primary' : 'secondary'}
        leading={<Download />}
        loading={download.isPending}
        disabled={!data.hasFile}
        onClick={() => download.mutate({ slipId })}
        data-testid="slip-download"
      >
        {t('download')}
      </Button>
      {!personal && data.fullCopy && <FullPayslip slipId={slipId} />}
      <Button
        variant={personal ? 'secondary' : 'primary'}
        leading={<Printer />}
        // A company's own slip prints as the page on screen; the standard one as before.
        onClick={() => (data.paper ? paper.current?.contentWindow?.print() : window.print())}
      >
        {t('print')}
      </Button>
      {personal && data.fullCopy && <FullPayslip slipId={slipId} />}
    </>
  );
  const sheet = data && (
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
  );
  return (
    <Page width="content" {...(personal ? { register, className: 'max-w-[868px]' } : {})}>
      <PageHeader
        back={back}
        title={
          data
            ? t(data.afterExit ? 'titleAdvice' : 'title', { month: month(data.period.from, true) })
            : t('payslip')
        }
        subtitle={data?.employee.name}
        actions={personal ? undefined : actions}
      />
      {slip.isLoading &&
        (personal ? <SlipLoading /> : <Skeleton className="h-96" rounded="card" />)}
      {slip.isError && <LoadError query={slip} title={errorText(slip.error)} />}
      {data && !data.hasFile && <Banner tone="info" title={t('fileComing')} />}
      {data && !personal && sheet}
      {data && personal && (
        <>
          <SlipSummary slip={data} actions={actions} />
          <section className="mt-12 print:mt-0" aria-labelledby="slip-paper-copy">
            <h2 id="slip-paper-copy" className="mb-3 text-title-2" data-print-hide>
              {t('paperCopy')}
            </h2>
            {sheet}
          </section>
        </>
      )}
    </Page>
  );
}

/** Lines that need their section said: the same line can also stand in the month's own pay. */
const NAMED_SECTIONS = [
  'arrears',
  'late_loss_of_pay',
  'loss_of_pay_taken_back',
  'adjustments',
] as const;

/**
 * What the person was paid, to read on a phone: net pay, then what it is made of. Every figure is the
 * slip's own; nothing is added up here. It stays out of print: the paper is what prints.
 */
function SlipSummary({ slip, actions }: { slip: SlipView; actions: ReactNode }) {
  const t = useTranslations('payrollOutputs.slip');
  const day = useDayLabel();
  const money = useMoney();
  return (
    <section
      aria-label={t('summary')}
      className="mt-2 flex flex-col gap-8"
      data-testid="slip-summary"
      data-print-hide
    >
      <div>
        <p className="text-body text-text-2">{t('net')}</p>
        <p className="num text-hero" data-testid="slip-summary-net">
          {money(slip.totals.net)}
        </p>
        <p className="mt-1 text-body text-text-2">
          {slip.bank
            ? t('paidOn', { date: day(slip.payDate), bank: slip.bank })
            : t('payDate', { date: day(slip.payDate) })}
        </p>
        <div className="mt-5 flex flex-wrap gap-3">{actions}</div>
      </div>
      <div className="grid gap-8 md:grid-cols-2">
        <SlipLines
          title={t('earnings')}
          lines={slip.earnings}
          totalLabel={t('grossTotal')}
          total={money(slip.totals.gross)}
        />
        <SlipLines
          title={t('deductions')}
          lines={slip.deductions}
          totalLabel={t('deductionsTotal')}
          total={money(slip.totals.deductions)}
        />
      </div>
      {/* The company's own paper groups pay under its own names. */}
      {slip.paper && <p className="text-callout text-text-2">{t('paperNames')}</p>}
    </section>
  );
}

function SlipLines({
  title,
  lines,
  totalLabel,
  total,
}: {
  title: string;
  lines: SlipView['earnings'];
  totalLabel: string;
  total: string;
}) {
  const t = useTranslations('payrollOutputs.slip');
  const money = useMoney();
  return (
    <div className="min-w-0">
      <h2 className="text-title-2">{title}</h2>
      <dl className="mt-1">
        {lines.map((l) => {
          const section = NAMED_SECTIONS.find((s) => s === l.section);
          return (
            <div
              key={l.key}
              className="flex items-baseline justify-between gap-4 border-b border-border py-2.5"
            >
              <dt className="min-w-0 break-words">
                {l.label}
                {section && (
                  <span className="block text-callout text-text-2">{t(`section.${section}`)}</span>
                )}
              </dt>
              <dd className="num shrink-0 text-right">{money(l.amount)}</dd>
            </div>
          );
        })}
        <div className="flex items-baseline justify-between gap-4 py-2.5 font-semibold">
          <dt>{totalLabel}</dt>
          <dd className="num shrink-0 text-right">{total}</dd>
        </div>
      </dl>
    </div>
  );
}

/** The summary's own shape while the slip is read. */
function SlipLoading() {
  const t = useTranslations('app');
  return (
    <LoadingRegion label={t('loading')} className="mt-2 flex flex-col gap-8">
      <div>
        <Skeleton className="h-[20px] w-48" rounded="xs" />
        <Skeleton className="mt-2 h-[40px] w-64" />
        <Skeleton className="mt-2 h-[20px] w-56" rounded="xs" />
        <div className="mt-5 flex gap-3">
          <Skeleton className="h-(--sh-control-md) w-40" />
          <Skeleton className="h-(--sh-control-md) w-24" />
        </div>
      </div>
      <div className="grid gap-8 md:grid-cols-2">
        {[0, 1].map((list) => (
          <div key={list} className="flex flex-col gap-5">
            <Skeleton className="h-[24px] w-28" rounded="xs" />
            {[0, 1, 2, 3].map((line) => (
              <div key={line} className="flex justify-between gap-4">
                <Skeleton className="h-[16px] w-32" rounded="xs" />
                <Skeleton className="h-[16px] w-24" rounded="xs" />
              </div>
            ))}
          </div>
        ))}
      </div>
    </LoadingRegion>
  );
}
