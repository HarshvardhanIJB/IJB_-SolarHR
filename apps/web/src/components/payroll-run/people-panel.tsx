'use client';

import {
  Badge,
  Banner,
  Button,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Select,
  SearchField,
  SkeletonTable,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { UnverifiedRulesBanner } from './unverified-banner';
import { useErrorText, useMoney, useRunAccess, type PersonRow, type RunDetail } from './hooks';

type SortKey = 'name' | 'net' | 'gross';

/** The people of the run with pay, deductions, net pay and cost, sortable; each opens its calculation. */
export function PeoplePanel({ run }: { run: RunDetail }) {
  const t = useTranslations('payrollRun.people');
  const errorText = useErrorText();
  const access = useRunAccess();
  const money = useMoney();
  const people = trpc.payrollRun.runs.people.useQuery({ runId: run.id }, { retry: false });
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortKey>('name');
  const [leaving, setLeaving] = useState<PersonRow | null>(null);
  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const list = (people.data ?? []).filter(
      (r) =>
        !needle ||
        r.personName.toLowerCase().includes(needle) ||
        (r.employeeCode ?? '').toLowerCase().includes(needle),
    );
    const big = (x: string | null) => BigInt(x ?? '0');
    return [...list].sort((a, b) =>
      sort === 'name'
        ? a.personName.localeCompare(b.personName)
        : sort === 'net'
          ? Number(big(b.net) - big(a.net))
          : Number(big(b.gross) - big(a.gross)),
    );
  }, [people.data, query, sort]);
  if (people.isLoading)
    return (
      <div className="rounded-card border border-border bg-surface">
        <SkeletonTable />
      </div>
    );
  if (people.isLoadingError) return <LoadError query={people} title={errorText(people.error)} />;
  // A refresh that failed leaves the people on screen with the error above them.
  const failed = people.isError ? (
    <LoadError query={people} title={errorText(people.error)} />
  ) : null;
  if ((people.data ?? []).length === 0)
    return (
      <div className="flex flex-col gap-4">
        {failed}
        <EmptyState illustration="people" title={t('empty')} />
      </div>
    );
  const figures = access.results;
  const canLeaveOut = access.prepare && run.status === 'draft';
  return (
    <div className="flex flex-col gap-4">
      {failed}
      {run.compute.state === 'done' && <UnverifiedRulesBanner runId={run.id} />}
      <div className="flex flex-wrap items-center gap-3">
        <SearchField
          className="w-full sm:w-72"
          aria-label={t('searchLabel')}
          value={query}
          onValueChange={setQuery}
          placeholder={t('searchLabel')}
        />
        {figures && (
          <Select
            className="w-44"
            aria-label={t('sortBy')}
            value={sort}
            onValueChange={(v) => setSort(v as SortKey)}
            options={(['name', 'net', 'gross'] as const).map((k) => ({
              value: k,
              label: `${t('sortBy')}: ${t(`sort.${k}`)}`,
            }))}
          />
        )}
      </div>
      {!figures && <Banner tone="info" title={t('noFigures')} />}
      <Table
        label={t('tableLabel')}
        className="hidden md:block"
        maxHeight="calc(100dvh - 72px)"
        pinFirstColumn
        data-testid="people-table"
      >
        <TableHead>
          <TableRow>
            <TableHeaderCell>{t('person')}</TableHeaderCell>
            <TableHeaderCell>{t('state')}</TableHeaderCell>
            {figures && (
              <>
                <TableHeaderCell align="right">{t('gross')}</TableHeaderCell>
                <TableHeaderCell align="right">{t('deductions')}</TableHeaderCell>
                <TableHeaderCell align="right">{t('net')}</TableHeaderCell>
                <TableHeaderCell align="right">{t('employerCost')}</TableHeaderCell>
              </>
            )}
            <TableHeaderCell>{t('flags')}</TableHeaderCell>
            {canLeaveOut && (
              <TableHeaderCell>
                <span className="sr-only">{t('actions')}</span>
              </TableHeaderCell>
            )}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((r) => (
            <TableRow
              key={r.personId}
              data-testid="person-row"
              data-person={r.personId}
              data-state={r.state}
            >
              <TableCell header>
                <PersonCell r={r} run={run} figures={figures} />
              </TableCell>
              <TableCell>
                <StateBadge r={r} />
                <LeftOutWhy r={r} />
              </TableCell>
              {figures && (
                <>
                  <TableCell align="right">{money(r.gross)}</TableCell>
                  <TableCell align="right">{money(r.deductions)}</TableCell>
                  <TableCell align="right" className="font-semibold">
                    {money(r.net)}
                  </TableCell>
                  <TableCell align="right" className="text-text-2">
                    {money(r.employerCost)}
                  </TableCell>
                </>
              )}
              <TableCell className="text-text-2">
                <Flags r={r} />
              </TableCell>
              {canLeaveOut && (
                <TableCell className="text-right">
                  <RowActions r={r} run={run} onLeave={() => setLeaving(r)} />
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <ul
        className="divide-y divide-border rounded-card border border-border bg-surface md:hidden"
        data-testid="people-cards"
      >
        {rows.map((r) => (
          <li
            key={r.personId}
            className="flex flex-col gap-1 px-4 py-3"
            data-testid="person-card"
            data-state={r.state}
          >
            <div className="flex items-start justify-between gap-3">
              <PersonCell r={r} run={run} figures={figures} />
              {figures && (
                <span className="num shrink-0 text-body font-semibold">
                  <span className="sr-only">{t('net')} </span>
                  {money(r.net)}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-3 text-callout text-text-2">
              <StateBadge r={r} />
              <Flags r={r} />
            </div>
            <LeftOutWhy r={r} />
            {figures && (
              <dl className="flex flex-wrap gap-x-4 text-callout">
                <div className="flex gap-1.5">
                  <dt className="text-text-2">{t('gross')}</dt>
                  <dd className="num">{money(r.gross)}</dd>
                </div>
                <div className="flex gap-1.5">
                  <dt className="text-text-2">{t('deductions')}</dt>
                  <dd className="num">{money(r.deductions)}</dd>
                </div>
              </dl>
            )}
            {canLeaveOut && (
              <div className="flex justify-end">
                <RowActions r={r} run={run} onLeave={() => setLeaving(r)} />
              </div>
            )}
          </li>
        ))}
      </ul>
      {leaving && <LeaveOutDialog run={run} person={leaving} onClose={() => setLeaving(null)} />}
    </div>
  );
}

/** The person, on one line: name (the way into their calculation), code, and how they are in the run. */
function PersonCell({ r, run, figures }: { r: PersonRow; run: RunDetail; figures: boolean }) {
  const t = useTranslations('payrollRun.people');
  const link = figures && r.resultStatus && r.state !== 'excluded' && r.mode !== 'release';
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 md:flex-nowrap">
      {link ? (
        <Link
          href={`/staff/payroll/runs/${run.id}/people/${r.personId}`}
          aria-label={`${t('open')}: ${r.personName}`}
          className="focus-ring cursor-pointer rounded-xs font-medium underline decoration-border-strong underline-offset-4 hover:decoration-text hover:decoration-2 focus-visible:decoration-text focus-visible:decoration-2"
          data-testid="open-sheet"
        >
          {r.personName}
        </Link>
      ) : (
        <span className="font-medium">{r.personName}</span>
      )}
      {r.employeeCode && <span className="code text-caption text-text-2">{r.employeeCode}</span>}
      {r.mode !== 'full' && (
        <span className="text-caption text-text-2">{t(`mode_${r.mode}` as never)}</span>
      )}
    </span>
  );
}

/** Why the person is left out of the run, for whoever decides whether to include them. */
function LeftOutWhy({ r }: { r: PersonRow }) {
  if (r.state !== 'excluded' || !r.reason) return null;
  return (
    <span
      className="mt-1 block max-w-[360px] whitespace-normal text-caption text-text-2"
      data-testid="left-out-why"
    >
      {r.reason}
    </span>
  );
}

/** What is particular about this month for the person, as words. */
function Flags({ r }: { r: PersonRow }) {
  const t = useTranslations('payrollRun.people');
  if (r.flags.length === 0) return null;
  return <span data-testid="flags">{r.flags.map((f) => t(`flag.${f}` as never)).join(' · ')}</span>;
}

function StateBadge({ r }: { r: PersonRow }) {
  const t = useTranslations('payrollRun.people');
  if (r.resultStatus === 'blocked' && r.state !== 'held')
    return <Badge tone="negative">{t('blocked')}</Badge>;
  return (
    <Badge
      tone={r.state === 'held' ? 'warning' : 'neutral'}
      {...(r.state === 'held' ? {} : { icon: false })}
    >
      {t(`state_${r.state}` as never)}
    </Badge>
  );
}

/** Leave a person out of a draft run, or put them back. */
function RowActions({ r, run, onLeave }: { r: PersonRow; run: RunDetail; onLeave: () => void }) {
  const t = useTranslations('payrollRun.people');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const include = trpc.payrollRun.runs.include.useMutation({
    onSuccess: () => void utils.payrollRun.invalidate(),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  if (r.state === 'included' && r.mode !== 'release')
    return (
      <Button size="sm" variant="ghost" onClick={onLeave} data-testid="leave-out">
        {t('exclude')}
      </Button>
    );
  if (r.state === 'excluded')
    return (
      <Button
        size="sm"
        variant="ghost"
        loading={include.isPending}
        onClick={() => include.mutate({ runId: run.id, personId: r.personId })}
      >
        {t('include')}
      </Button>
    );
  return null;
}

function LeaveOutDialog({
  run,
  person,
  onClose,
}: {
  run: RunDetail;
  person: PersonRow;
  onClose: () => void;
}) {
  const t = useTranslations('payrollRun.people');
  const tc = useTranslations('payrollRun.common');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [reason, setReason] = useState('');
  const exclude = trpc.payrollRun.runs.exclude.useMutation({
    onSuccess: () => {
      void utils.payrollRun.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('excludeTitle', { name: person.personName })}
        description={t('excludeText')}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              disabled={reason.trim().length < 5}
              loading={exclude.isPending}
              onClick={() =>
                exclude.mutate({ runId: run.id, personId: person.personId, reason: reason.trim() })
              }
              data-testid="leave-out-confirm"
            >
              {t('excludeAction')}
            </Button>
          </>
        }
      >
        <Field label={t('reason')}>
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            maxLength={300}
          />
        </Field>
      </DialogContent>
    </Dialog>
  );
}
