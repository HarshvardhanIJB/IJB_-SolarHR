'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  MoneyInput,
  Page,
  PageHeader,
  PageSkeleton,
  toast,
  useIsPhone,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { monthText, useMoney } from '../loans/hooks';
import { ApprovalPanel } from '../org/approval-panel';
import { useAsk } from '../payroll-run/use-ask';
import { STATUS_TONE, useOpeningError, type OpeningReview } from './hooks';
import { MonthsTable } from './months-table';

/**
 * One import as its approver sees it: the totals by quarter and legal entity to hold against the
 * returns filed, each person against the salary on record, and the decision.
 */
export function BatchPage({ batchId }: { batchId: string }) {
  const t = useTranslations('openingPay.batch');
  const fail = useOpeningError();
  const query = trpc.openingPay.batch.useQuery({ batchId }, { retry: false });
  if (query.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  if (query.isLoadingError)
    return (
      <Page>
        <LoadError query={query} title={fail(query.error)} />
      </Page>
    );
  return <Review data={query.data!} />;
}

function Review({ data }: { data: OpeningReview }) {
  const t = useTranslations('openingPay.batch');
  const tb = useTranslations('openingPay.batchStatus');
  const tr = useTranslations('openingPay.bring');
  const money = useMoney();
  const fail = useOpeningError();
  const utils = trpc.useUtils();
  const failed = (error: unknown) => toast({ title: fail(error), tone: 'negative' });
  const submit = trpc.openingPay.submit.useMutation({
    onSuccess: async () => {
      toast({ title: tr('sent'), tone: 'positive' });
      await utils.openingPay.invalidate();
    },
    onError: failed,
  });
  const discard = trpc.openingPay.discard.useMutation({
    onSuccess: async () => {
      toast({ title: tr('dropped') });
      await utils.openingPay.invalidate();
    },
    onError: failed,
  });
  const dropping = useAsk<true>();
  const { batch } = data;
  const figures = batch.kind === 'figures';
  const unsent = batch.status === 'dry_run_clean' || batch.status === 'dry_run_errors';
  return (
    <Page>
      <PageHeader
        title={t(figures ? 'title' : 'statementTitle', { year: batch.taxYear })}
        back={{ href: '/staff/payroll/opening', label: t('back') }}
        subtitle={[
          batch.fileName,
          batch.preparedBy ? t('preparedBy', { name: batch.preparedBy }) : null,
          batch.approvedBy ? t('approvedBy', { name: batch.approvedBy }) : null,
        ]
          .filter(Boolean)
          .join(' · ')}
        meta={<Badge tone={STATUS_TONE[batch.status]}>{tb(batch.status)}</Badge>}
      />
      <div className="flex flex-col gap-4">
        {batch.note && (
          <p className="text-callout text-text-2">{t('note', { note: batch.note })}</p>
        )}
        {batch.status === 'dry_run_errors' && (
          <Banner tone="negative" title={t('errorsTitle')}>
            <ul className="list-disc pl-5">
              {batch.issues.slice(0, 40).map((issue, i) => (
                <li key={`${issue.row}-${i}`}>
                  {issue.row > 0
                    ? tr('rowIssue', { row: issue.row, message: issue.message })
                    : tr('fileIssue', { message: issue.message })}
                </li>
              ))}
              {batch.issues.length > 40 && (
                <li>
                  {/* The server keeps 200 issues at most: a full list may have been cut. */}
                  {tr(batch.issues.length >= 200 ? 'moreAtLeast' : 'more', {
                    count: batch.issues.length - 40,
                  })}
                </li>
              )}
            </ul>
          </Banner>
        )}
        {unsent && batch.mine && (
          <Card>
            <CardHeader title={t('notSent')} />
            <div className="flex flex-wrap gap-2">
              {batch.status === 'dry_run_clean' && (
                <Button
                  variant="primary"
                  loading={submit.isPending}
                  onClick={() => submit.mutate({ batchId: batch.id })}
                >
                  {tr('send')}
                </Button>
              )}
              <Button loading={discard.isPending} onClick={() => dropping.ask(true)}>
                {tr('drop')}
              </Button>
              <ConfirmDialog
                open={dropping.asked !== null}
                onOpenChange={dropping.onOpenChange}
                title={tr('dropTitle')}
                description={tr('dropText')}
                confirmLabel={tr('drop')}
                cancelLabel={tr('keep')}
                destructive
                onConfirm={() => discard.mutate({ batchId: batch.id })}
              />
            </div>
          </Card>
        )}
        {data.quarters.length > 0 && <Quarters data={data} />}
        {data.people.length > 0 && <People data={data} />}
        {data.statements.length > 0 && (
          <Card data-testid="opening-statements">
            <CardHeader title={t('statements')} />
            <ul className="divide-y divide-border text-callout">
              {data.statements.map((person) => (
                <li key={`${person.personId}-${person.entityName}`} className="py-2">
                  <Link
                    href={`/staff/payroll/opening/people/${person.personId}`}
                    className="text-accent-ink hover:underline"
                  >
                    {person.name}
                  </Link>
                  <span className="text-text-2"> · {person.entityName}</span>
                </li>
              ))}
            </ul>
          </Card>
        )}
        {data.people.length > 0 && (
          <p className="text-callout" data-testid="opening-total">
            {t('total')}: {t('taxable')} <span className="num">{money(data.totals.taxable)}</span> ·{' '}
            {t('tds')} <span className="num">{money(data.totals.tds)}</span>
          </p>
        )}
        {data.fallback && (
          <Banner
            tone={data.fallback.blocked ? 'negative' : 'info'}
            title={t(data.fallback.blocked ? 'blockedTitle' : 'fallbackTitle', {
              names: data.fallback.approvers.join(', '),
            })}
          >
            {t(data.fallback.blocked ? 'blockedText' : 'fallbackText', {
              names: data.fallback.approvers.join(', '),
            })}
          </Banner>
        )}
        {batch.approvalRequestId && (
          <ApprovalPanel
            requestId={batch.approvalRequestId}
            rejectNeedsReason
            onDecided={() => void utils.openingPay.invalidate()}
          />
        )}
      </div>
    </Page>
  );
}

/** A return's figure beside the total it is held against: typed by the approver, else as stored. */
function ReturnFigure({
  label,
  value,
  total,
  onChange,
}: {
  label: string;
  value: string | null;
  total: string;
  /** Absent: nothing may be typed. */
  onChange?: ((paise: string | null) => void) | undefined;
}) {
  const t = useTranslations('openingPay.month');
  const money = useMoney();
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-2">
      {onChange ? (
        <MoneyInput
          aria-label={label}
          className="w-36 text-right"
          value={value === null ? null : BigInt(value)}
          onValueChange={(v) => onChange(v === null ? null : String(v))}
        />
      ) : (
        <span className="num">{money(value)}</span>
      )}
      {value !== null && value !== total && <Badge tone="warning">{t('differs')}</Badge>}
    </span>
  );
}

function Quarters({ data }: { data: OpeningReview }) {
  const t = useTranslations('openingPay.batch');
  const money = useMoney();
  const fail = useOpeningError();
  const utils = trpc.useUtils();
  // Phone and wide screen share what has been typed; only one of the two layouts is shown.
  const wide = useIsPhone() === false;
  const [typed, setTyped] = useState<
    Record<string, { returnTaxable?: string | null; returnTds?: string | null }>
  >({});
  const save = trpc.openingPay.saveReturns.useMutation({
    onSuccess: async () => {
      toast({ title: t('returnsSaved'), tone: 'positive' });
      await utils.openingPay.batch.invalidate();
      setTyped({});
    },
    onError: (error) => toast({ title: fail(error), tone: 'negative' }),
  });
  const amounts = ['taxable', 'tds', 'allTaxable', 'allTds'] as const;
  const returns = [
    { key: 'returnTaxable', total: 'allTaxable', label: 'returnTaxableFor' },
    { key: 'returnTds', total: 'allTds', label: 'returnTdsFor' },
  ] as const;
  type Quarter = OpeningReview['quarters'][number];
  const idOf = (q: Quarter) => `${q.legalEntityId}-${q.quarter}`;
  const valueOf = (q: Quarter, key: 'returnTaxable' | 'returnTds') => {
    const mine = typed[idOf(q)];
    return mine && key in mine ? (mine[key] ?? null) : q[key];
  };
  const figure = (q: Quarter, column: (typeof returns)[number]) => (
    <ReturnFigure
      label={t(column.label, { number: q.quarter, entity: q.entityName })}
      value={valueOf(q, column.key)}
      total={q[column.total]}
      onChange={
        data.canEnterReturns
          ? (v) => setTyped((now) => ({ ...now, [idOf(q)]: { ...now[idOf(q)], [column.key]: v } }))
          : undefined
      }
    />
  );
  return (
    <Card data-testid="opening-quarters">
      <CardHeader title={t('quarters')} subtitle={t('quartersText')} />
      {wide && (
        <Table label={t('quarters')} pinFirstColumn bordered={false} className="-mx-4 max-w-none">
          <TableHead>
            <TableRow>
              <TableHeaderCell className="whitespace-normal">{t('entity')}</TableHeaderCell>
              <TableHeaderCell className="whitespace-normal">{t('quarter')}</TableHeaderCell>
              {amounts.map((a) => (
                <TableHeaderCell key={a} align="right" className="whitespace-normal">
                  {t(a)}
                </TableHeaderCell>
              ))}
              {returns.map((column) => (
                <TableHeaderCell key={column.key} align="right" className="whitespace-normal">
                  {t(column.key)}
                </TableHeaderCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {data.quarters.map((q) => (
              <TableRow key={`${q.entityName}-${q.quarter}`} data-testid="opening-quarter">
                <TableCell header>{q.entityName}</TableCell>
                <TableCell>{t('quarterName', { number: q.quarter })}</TableCell>
                {amounts.map((a) => (
                  <TableCell key={a} align="right">
                    {money(q[a])}
                  </TableCell>
                ))}
                {returns.map((column) => (
                  <TableCell key={column.key} align="right">
                    {figure(q, column)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {!wide && (
        <ul className="divide-y divide-border">
          {data.quarters.map((q) => (
            <li
              key={`${q.entityName}-${q.quarter}`}
              className="py-2 text-callout"
              data-testid="opening-quarter-card"
            >
              <p className="font-medium">
                {t('quarterName', { number: q.quarter })} · {q.entityName}
              </p>
              <dl className="text-caption text-text-2">
                {amounts.map((a) => (
                  <div key={a} className="flex justify-between gap-2">
                    <dt>{t(a)}</dt>
                    <dd className="num">{money(q[a])}</dd>
                  </div>
                ))}
              </dl>
              {returns.map((column) => (
                <div key={column.key} className="mt-2 flex flex-wrap justify-between gap-2">
                  <span className="text-caption text-text-2">{t(column.key)}</span>
                  {figure(q, column)}
                </div>
              ))}
            </li>
          ))}
        </ul>
      )}
      {data.canEnterReturns && (
        <div className="mt-3">
          <Button
            loading={save.isPending}
            disabled={Object.keys(typed).length === 0}
            onClick={() =>
              save.mutate({
                batchId: data.batch.id,
                figures: data.quarters.map((q) => ({
                  legalEntityId: q.legalEntityId,
                  quarter: q.quarter,
                  taxable: valueOf(q, 'returnTaxable'),
                  tds: valueOf(q, 'returnTds'),
                })),
              })
            }
          >
            {t('saveReturns')}
          </Button>
        </div>
      )}
    </Card>
  );
}

function People({ data }: { data: OpeningReview }) {
  const t = useTranslations('openingPay.batch');
  const money = useMoney();
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Card data-testid="opening-people">
      <CardHeader
        title={t('people')}
        subtitle={t('flaggedText', { percent: data.tolerancePercent })}
      />
      <p className="mb-2 text-callout" data-testid="opening-flagged">
        {t('flagged', { count: data.totals.flagged })}
      </p>
      <ul className="divide-y divide-border">
        {data.people.map((person) => {
          const key = `${person.personId}-${person.entityName}`;
          const shown = open === key;
          return (
            <li key={key} className="py-3" data-testid="opening-review-person">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <div className="min-w-0 basis-full sm:basis-0 sm:flex-1">
                  <Link
                    href={`/staff/payroll/opening/people/${person.personId}`}
                    className="text-headline text-accent-ink hover:underline"
                  >
                    {person.name}
                  </Link>
                  <p className="text-caption text-text-2">
                    {person.entityName}
                    {person.regime && <> · {t('regime', { regime: t(person.regime) })}</>}
                  </p>
                </div>
                <p className="text-callout">
                  {t('taxable')} <span className="num">{money(person.taxable)}</span>
                  <br />
                  {t('tds')} <span className="num">{money(person.tds)}</span>
                </p>
                {person.flagged > 0 && (
                  <Badge tone="warning">{t('flagged', { count: person.flagged })}</Badge>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  aria-expanded={shown}
                  onClick={() => setOpen(shown ? null : key)}
                >
                  {shown ? t('hide') : t('show')}
                </Button>
              </div>
              {person.changes && <Changes changes={person.changes} />}
              {shown && (
                <div className="mt-2">
                  <MonthsTable rows={person.months} label={t('months', { name: person.name })} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** What a correction changes against the version it replaces, month by month. */
function Changes({
  changes,
}: {
  changes: NonNullable<OpeningReview['people'][number]['changes']>;
}) {
  const t = useTranslations('openingPay.batch');
  const money = useMoney();
  const changed = changes.filter((c) => c.changed);
  return (
    <div className="mt-2" data-testid="opening-changes">
      <p className="text-callout font-medium">
        {changed.length === 0 ? t('unchanged') : t('changes')}
      </p>
      <ul className="text-callout">
        {changed.map((c) => (
          <li key={c.month} className="py-1" data-month={c.month}>
            {monthText(c.month)}:{' '}
            {!c.after ? (
              <>
                {t('removed')}
                {c.reason && <> · {c.reason}</>}
              </>
            ) : !c.before ? (
              t('added')
            ) : (
              t('differs')
            )}
            <span className="block text-caption text-text-2">
              {(['taxable', 'tds', 'professionalTax', 'gross'] as const)
                .filter((k) => c.before?.[k] !== c.after?.[k])
                .map((k) => (
                  <span key={k} className="block">
                    {t(`change.${k}`)}:{' '}
                    <span className="num">{c.before ? money(c.before[k]) : '—'}</span> →{' '}
                    <span className="num">{c.after ? money(c.after[k]) : '—'}</span>
                  </span>
                ))}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
