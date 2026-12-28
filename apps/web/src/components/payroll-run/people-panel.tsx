'use client';

import {
  Avatar,
  Badge,
  Banner,
  Button,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Select,
  SearchField,
  Skeleton,
  Tag,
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
  if (people.isLoading) return <Skeleton className="h-64" rounded="card" />;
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
      <div className="hidden overflow-x-auto rounded-card border border-border bg-surface shadow-card md:block">
        <table
          className="w-full border-collapse text-callout"
          aria-label={t('tableLabel')}
          data-testid="people-table"
        >
          <thead>
            <tr className="bg-surface-2 text-left text-caption text-text-2">
              <th scope="col" className="px-4 py-2">
                {t('person')}
              </th>
              <th scope="col" className="px-3 py-2">
                {t('state')}
              </th>
              {figures && (
                <>
                  <th scope="col" className="px-3 py-2 text-right">
                    {t('gross')}
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    {t('deductions')}
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    {t('net')}
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    {t('employerCost')}
                  </th>
                </>
              )}
              <th scope="col" className="px-3 py-2">
                <span className="sr-only">{t('open')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr
                key={r.personId}
                className="border-t border-border"
                data-testid="person-row"
                data-person={r.personId}
                data-state={r.state}
              >
                <td className="px-4 py-3">
                  <PersonCell r={r} run={run} figures={figures} />
                </td>
                <td className="px-3 py-3">
                  <StateBadge r={r} />
                </td>
                {figures && (
                  <>
                    <td className="num px-3 py-3 text-right">{money(r.gross)}</td>
                    <td className="num px-3 py-3 text-right">{money(r.deductions)}</td>
                    <td className="num px-3 py-3 text-right font-semibold">{money(r.net)}</td>
                    <td className="num px-3 py-3 text-right text-text-2">
                      {money(r.employerCost)}
                    </td>
                  </>
                )}
                <td className="px-3 py-3 text-right">
                  <RowActions
                    r={r}
                    run={run}
                    canLeaveOut={canLeaveOut}
                    figures={figures}
                    onLeave={() => setLeaving(r)}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="flex flex-col gap-3 md:hidden" data-testid="people-cards">
        {rows.map((r) => (
          <li
            key={r.personId}
            className="rounded-card border border-border bg-surface p-4 shadow-card"
            data-testid="person-card"
            data-state={r.state}
          >
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <PersonCell r={r} run={run} figures={figures} />
              </div>
              <StateBadge r={r} />
            </div>
            {figures && (
              <dl className="mt-3 grid grid-cols-3 gap-2 text-callout">
                <div>
                  <dt className="text-caption text-text-2">{t('gross')}</dt>
                  <dd className="num">{money(r.gross)}</dd>
                </div>
                <div>
                  <dt className="text-caption text-text-2">{t('deductions')}</dt>
                  <dd className="num">{money(r.deductions)}</dd>
                </div>
                <div>
                  <dt className="text-caption text-text-2">{t('net')}</dt>
                  <dd className="num font-semibold">{money(r.net)}</dd>
                </div>
              </dl>
            )}
            <div className="mt-3 flex justify-end">
              <RowActions
                r={r}
                run={run}
                canLeaveOut={canLeaveOut}
                figures={figures}
                onLeave={() => setLeaving(r)}
              />
            </div>
          </li>
        ))}
      </ul>
      {leaving && <LeaveOutDialog run={run} person={leaving} onClose={() => setLeaving(null)} />}
    </div>
  );
}

function PersonCell({ r, run, figures }: { r: PersonRow; run: RunDetail; figures: boolean }) {
  const t = useTranslations('payrollRun.people');
  const link = figures && r.resultStatus && r.state !== 'excluded' && r.mode !== 'release';
  const name = (
    <span className="flex items-center gap-3">
      <Avatar name={r.personName} size="sm" decorative />
      <span className="min-w-0">
        <span className="block truncate font-medium">{r.personName}</span>
        <span className="block text-caption text-text-2">
          {[r.employeeCode, r.mode !== 'full' ? t(`mode_${r.mode}` as never) : null]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </span>
    </span>
  );
  return (
    <div className="min-w-0">
      {link ? (
        <Link
          href={`/staff/payroll/runs/${run.id}/people/${r.personId}`}
          className="rounded-control outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          data-testid="open-sheet"
        >
          {name}
        </Link>
      ) : (
        name
      )}
      {r.state === 'excluded' && r.reason && (
        <span className="mt-1 block text-caption text-text-2" data-testid="left-out-why">
          {r.reason}
        </span>
      )}
      {r.flags.length > 0 && (
        <span className="mt-1.5 flex flex-wrap gap-1" data-testid="flags">
          {r.flags.map((f) => (
            <Tag key={f}>{t(`flag.${f}` as never)}</Tag>
          ))}
        </span>
      )}
    </div>
  );
}

function StateBadge({ r }: { r: PersonRow }) {
  const t = useTranslations('payrollRun.people');
  if (r.resultStatus === 'blocked' && r.state !== 'held')
    return <Badge tone="negative">{t('blocked')}</Badge>;
  return (
    <Badge
      tone={r.state === 'included' ? 'positive' : r.state === 'held' ? 'warning' : 'neutral'}
      icon={false}
    >
      {t(`state_${r.state}` as never)}
    </Badge>
  );
}

function RowActions({
  r,
  run,
  canLeaveOut,
  figures,
  onLeave,
}: {
  r: PersonRow;
  run: RunDetail;
  canLeaveOut: boolean;
  figures: boolean;
  onLeave: () => void;
}) {
  const t = useTranslations('payrollRun.people');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const include = trpc.payrollRun.runs.include.useMutation({
    onSuccess: () => void utils.payrollRun.invalidate(),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <span className="inline-flex items-center gap-1">
      {figures && r.resultStatus && r.state !== 'excluded' && r.mode !== 'release' && (
        <Button asChild size="sm" variant="ghost">
          <Link
            href={`/staff/payroll/runs/${run.id}/people/${r.personId}`}
            aria-label={`${t('open')}: ${r.personName}`}
          >
            {t('open')}
          </Link>
        </Button>
      )}
      {canLeaveOut && r.state === 'included' && r.mode !== 'release' && (
        <Button size="sm" variant="ghost" onClick={onLeave} data-testid="leave-out">
          {t('exclude')}
        </Button>
      )}
      {canLeaveOut && r.state === 'excluded' && (
        <Button
          size="sm"
          variant="ghost"
          loading={include.isPending}
          onClick={() => include.mutate({ runId: run.id, personId: r.personId })}
        >
          {t('include')}
        </Button>
      )}
    </span>
  );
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
