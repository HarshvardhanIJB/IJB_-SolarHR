'use client';

import {
  Badge,
  Banner,
  Button,
  CardHeader,
  DatePicker,
  DescriptionList,
  EmptyState,
  Field,
  MoneyInput,
  Select,
  Sheet,
  SheetContent,
  Skeleton,
  Textarea,
  formatDate,
  toast,
} from '@solarhr/ui';
import { Eye, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { PAY_REASONS } from '@solarhr/module-compensation/client';
import { trpc } from '../../trpc/client';
import { ApprovalPanel } from '../org/approval-panel';
import { RevealDialog } from '../people/reveal-dialog';
import { BandPlaceView } from './band-place';
import { ContributionCard } from './contribution-card';
import { ExceptionSheet } from './exception-sheet';
import { ReportView } from './report-view';
import { RevisionSheet } from './revision-sheet';
import {
  STATUS_TONE,
  rupees,
  useDefaultDate,
  useCompError,
  type PayOverview,
  type Report,
} from './hooks';
import { LoadError } from '../load-error';

type Assignment = NonNullable<PayOverview['current']>;

/**
 * Pay of one employment: the amount masked (revealed only with permission and a reason, audited),
 * its place in the band, the structure, history, a pending change with its approval, contribution
 * settings and allowance exceptions. Used by the Pay tab of the employee record and by the
 * assignments list.
 */
export function PayPanel({
  employmentId,
  personName,
}: {
  employmentId: string;
  personName: string;
}) {
  const t = useTranslations('compensation.pay');
  const errorText = useCompError();
  const utils = trpc.useUtils();
  const q = trpc.compensation.pay.overview.useQuery({ employmentId }, { retry: false });
  const exceptions = trpc.compensation.exceptions.list.useQuery({ employmentId }, { retry: false });
  const reveal = trpc.compensation.pay.reveal.useMutation();
  const [proposing, setProposing] = useState(false);
  // A change of pay that is already there is a revision: dated, banded, with a letter (WP-38).
  const [revising, setRevising] = useState(false);
  const [revealing, setRevealing] = useState<Assignment | null>(null);
  const [excepting, setExcepting] = useState(false);
  const refresh = () => void utils.compensation.invalidate();

  if (q.isLoadingError)
    return (
      <LoadError query={q} title={t('loadFailed')}>
        {errorText(q.error)}
      </LoadError>
    );
  if (!q.data) return <Skeleton className="h-64 w-full" />;
  const d = q.data;
  const cur = d.current;
  return (
    <div
      className="flex flex-col divide-y divide-border [&>section:first-child]:pt-0 [&>section]:py-5"
      data-testid="pay-panel"
    >
      {/* A refresh that failed leaves the pay on screen with the error above it. */}
      {q.isError && (
        <LoadError query={q} title={t('loadFailed')}>
          {errorText(q.error)}
        </LoadError>
      )}
      <section>
        <CardHeader
          title={t('title')}
          subtitle={t('subtitle')}
          action={
            d.canManage && !d.pending ? (
              <Button
                size="sm"
                variant="primary"
                leading={<Plus />}
                onClick={() => (cur ? setRevising(true) : setProposing(true))}
              >
                {cur ? t('revise') : t('assign')}
              </Button>
            ) : undefined
          }
        />
        {cur ? (
          <div className="flex flex-col gap-4">
            <DescriptionList
              columns={2}
              items={[
                {
                  label: t('annualPay'),
                  value: (
                    <span className="flex items-center gap-2">
                      <span
                        className="num text-title-2"
                        data-testid="pay-amount"
                        aria-label={t('masked')}
                      >
                        {cur.amount}
                      </span>
                      {d.canReveal && (
                        <Button size="sm" leading={<Eye />} onClick={() => setRevealing(cur)}>
                          {t('reveal')}
                          <span className="sr-only"> {t('annualPay')}</span>
                        </Button>
                      )}
                    </span>
                  ),
                },
                { label: t('structure'), value: `${cur.structureName} · v${cur.versionNo}` },
                {
                  label: t('effective'),
                  value: <span className="num">{formatDate(cur.effectiveFrom)}</span>,
                },
                { label: t('reason'), value: t(`reasons.${cur.reason}` as never) },
              ]}
            />
            <div>
              <h4 className="mb-1 text-callout text-text-2">{t('bandPlace')}</h4>
              <BandPlaceView place={cur.place} band={d.band} />
            </div>
          </div>
        ) : (
          <EmptyState
            illustration="inbox"
            title={t('noneTitle')}
            description={t('noneBody', { name: personName })}
          />
        )}
        {d.pending && (
          <div className="mt-4 flex flex-col gap-2">
            <Banner
              tone="info"
              title={t('pendingTitle', { date: formatDate(d.pending.effectiveFrom) })}
            >
              {t('pendingBody')}
            </Banner>
            {d.pending.approvalRequestId && (
              <ApprovalPanel requestId={d.pending.approvalRequestId} onDecided={refresh} />
            )}
          </div>
        )}
      </section>

      {d.history.length > 0 && (
        <section>
          <CardHeader title={t('history')} />
          <ul className="flex flex-col divide-y divide-border" data-testid="pay-history">
            {d.history.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center gap-3 py-2">
                <span className="num text-callout">
                  {h.effectiveTo
                    ? `${formatDate(h.effectiveFrom)} – ${formatDate(h.effectiveTo)}`
                    : formatDate(h.effectiveFrom)}
                </span>
                <span className="text-callout text-text-2">
                  {t(`reasons.${h.reason}` as never)}
                </span>
                <span className="num text-callout text-text-2">{h.amount}</span>
                <Badge tone={STATUS_TONE[h.status]}>{t(`status.${h.status}` as never)}</Badge>
                {d.canReveal && (h.status === 'active' || h.status === 'superseded') && (
                  <Button
                    size="sm"
                    className="ml-auto"
                    leading={<Eye />}
                    onClick={() => setRevealing(h)}
                  >
                    {t('reveal')}
                    <span className="sr-only"> {formatDate(h.effectiveFrom)}</span>
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <ContributionCard employmentId={employmentId} />

      <section>
        <CardHeader
          title={t('exceptionsTitle')}
          subtitle={t('exceptionsBody')}
          action={
            <Button size="sm" leading={<Plus />} onClick={() => setExcepting(true)}>
              {t('requestException')}
            </Button>
          }
        />
        {exceptions.isError && <LoadError query={exceptions} />}
        {exceptions.isLoading ? (
          <Skeleton className="h-12 w-full" />
        ) : exceptions.data && exceptions.data.length === 0 ? (
          <p className="text-callout text-text-2">{t('noExceptions')}</p>
        ) : exceptions.data ? (
          <ul className="flex flex-col divide-y divide-border">
            {exceptions.data.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-3 py-2">
                <span className="font-medium">{t(`allowances.${e.allowanceKey}` as never)}</span>
                <span className="num text-callout text-text-2">
                  {formatDate(e.fromDate)} – {formatDate(e.toDate)}
                </span>
                <Badge tone={STATUS_TONE[e.status]}>{t(`status.${e.status}` as never)}</Badge>
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <ProposeSheet
        key={proposing ? 'open' : 'closed'}
        open={proposing}
        onClose={() => setProposing(false)}
        employmentId={employmentId}
        personName={personName}
        gradeCode={d.gradeCode}
        band={d.band}
        hasCurrent={!!cur}
      />
      {revising && (
        <RevisionSheet
          open
          onClose={() => setRevising(false)}
          employmentId={employmentId}
          personName={personName}
        />
      )}
      {excepting && (
        <ExceptionSheet open onClose={() => setExcepting(false)} employmentId={employmentId} />
      )}
      <RevealDialog
        open={revealing !== null}
        onOpenChange={(o) => !o && setRevealing(null)}
        label={t('annualPay')}
        subject={personName}
        reveal={async (reason) => {
          const r = await reveal.mutateAsync({ assignmentId: revealing!.id, reason });
          return `${rupees(r.annualPayPaise)} ${t('perYear')} (${rupees(r.monthlyPaise)} ${t('perMonth')})`;
        }}
        errorText={errorText}
      />
    </div>
  );
}

function ProposeSheet({
  open,
  onClose,
  employmentId,
  personName,
  gradeCode,
  band,
  hasCurrent,
}: {
  open: boolean;
  onClose: () => void;
  employmentId: string;
  personName: string;
  gradeCode: string;
  band: { minPaise: string; maxPaise: string } | null;
  hasCurrent: boolean;
}) {
  const t = useTranslations('compensation.pay');
  const tc = useTranslations('compensation.common');
  const errorText = useCompError();
  const utils = trpc.useUtils();
  const [amount, setAmount] = useState<bigint | null>(null);
  const [from, setFrom] = useDefaultDate();
  const [reason, setReason] = useState<string>(hasCurrent ? 'revision' : 'joining');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  // The "enter the amount and the date" notice follows the inputs: it appears after a submit
  // attempt and goes as soon as they are filled in.
  const [attempted, setAttempted] = useState(false);
  const incomplete = !amount || !from;
  const [refusal, setRefusal] = useState<Report | null>(null);
  const propose = trpc.compensation.pay.propose.useMutation({
    onSuccess: (r) => {
      if (r.ok) {
        toast({ title: t('proposed'), tone: 'positive' });
        void utils.compensation.invalidate();
        onClose();
      } else {
        setRefusal(r.report);
      }
    },
    onError: (e) => setError(errorText(e)),
  });
  const submit = () => {
    setError(null);
    setRefusal(null);
    setAttempted(true);
    if (!amount || !from) return;
    propose.mutate({
      employmentId,
      assignment: {
        annualPay: amount.toString(),
        effectiveFrom: from,
        reason: reason as (typeof PAY_REASONS)[number],
        note: note.trim() ? note : null,
      },
    });
  };
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={t('proposeTitle', { name: personName })}
        description={t('proposeBody', { grade: gradeCode })}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button variant="primary" loading={propose.isPending} onClick={submit}>
              {t('propose')}
            </Button>
          </>
        }
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {band && (
            <Banner
              tone="info"
              title={t('bandHint', {
                grade: gradeCode,
                min: rupees(band.minPaise),
                max: rupees(band.maxPaise),
              })}
            />
          )}
          <Field label={t('fields.annualPay')} hint={t('fields.annualPayHint')} required>
            <MoneyInput
              value={amount}
              onValueChange={setAmount}
              aria-label={t('fields.annualPay')}
            />
          </Field>
          <Field label={t('fields.effective')} required>
            <DatePicker value={from} onValueChange={setFrom} />
          </Field>
          <Field label={t('fields.reason')} required>
            <Select
              value={reason}
              onValueChange={setReason}
              options={PAY_REASONS.map((r) => ({ value: r, label: t(`reasons.${r}`) }))}
            />
          </Field>
          <Field label={t('fields.note')} optionalLabel={tc('optional')}>
            <Textarea
              rows={2}
              value={note}
              maxLength={300}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          {attempted && incomplete && <Banner tone="negative" title={t('incomplete')} />}
          {error && <Banner tone="negative" title={error} />}
          {refusal && (
            <div className="flex flex-col gap-2">
              <Banner tone="negative" title={t('refused')} />
              <ReportView report={refusal} />
            </div>
          )}
        </form>
      </SheetContent>
    </Sheet>
  );
}
