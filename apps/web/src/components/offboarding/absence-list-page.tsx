'use client';

import {
  Banner,
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Page,
  PageHeader,
  SegmentedControl,
  Skeleton,
  toast,
} from '@solarhr/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useCan } from '../org/hooks';
import { PersonPicker, Row, useNs } from '../records/shared';
import { day, useExitError, useExitFail } from './shared';

export const absenceTone = {
  open: 'warning',
  deciding: 'accent',
  returned: 'positive',
  resigned: 'neutral',
  abandoned: 'neutral',
  superseded: 'neutral',
} as const;

/** Cases of people absent without notice, and opening one from the alert or by hand. */
export function AbsenceListPage() {
  const t = useNs('offboarding.absenceList');
  const ts = useNs('offboarding.absenceStage');
  const errorText = useExitError();
  const [show, setShow] = useState<'open' | 'closed'>('open');
  const query = trpc.offboarding.absence.list.useQuery({ open: show === 'open' }, { retry: false });
  const { can } = useCan();
  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {can('offboarding.absence.open') && <Open />}
      <div className="mb-4">
        <SegmentedControl
          aria-label={t('show')}
          value={show}
          onValueChange={setShow}
          options={[
            { value: 'open', label: t('open') },
            { value: 'closed', label: t('closed') },
          ]}
        />
      </div>
      {query.isError && <LoadError query={query} title={errorText(query.error)} />}
      {query.isLoading ? (
        <Skeleton className="h-48 w-full" rounded="card" />
      ) : query.isLoadingError ? null : query.data!.length === 0 ? (
        <Card>
          <EmptyState illustration="done" title={t('emptyTitle')} description={t('emptyBody')} />
        </Card>
      ) : (
        <Card>
          <ul>
            {query.data!.map((row) => (
              <Row
                key={row.id}
                testId="absence-row"
                actions={
                  <Badge tone={absenceTone[row.stage as keyof typeof absenceTone]}>
                    {ts(row.stage)}
                  </Badge>
                }
              >
                <Link
                  href={`/staff/people/exits/absence/${row.id}`}
                  className="rounded-control text-headline text-accent-ink hover:underline"
                >
                  {row.personName}
                </Link>
                <p className="text-callout text-text-2">
                  {t('absentFrom', { date: day(row.absentFrom) })}
                </p>
                <p className="text-callout">
                  {t('notices', { sent: row.noticesSent, planned: row.noticesPlanned })}
                </p>
                <OwedMonths owed={row.owed} />
              </Row>
            ))}
          </ul>
        </Card>
      )}
    </Page>
  );
}

/** The months of an absence no pay run has paid, or nothing where there are none. */
export function OwedMonths({
  owed,
}: {
  owed: readonly {
    month: string;
    state: string;
    days: number;
    from: string;
    to: string;
    unknown: number;
    noRun: boolean;
  }[];
}) {
  const t = useNs('offboarding.absenceList');
  if (owed.length === 0) return null;
  const months = owed.map((o) => {
    const month = monthName.format(new Date(`${o.month}-01T00:00:00Z`));
    if (o.state === 'not_run') return t('owedNotRun', { month });
    if (o.state === 'owed')
      return t('owedDays', { month, days: o.days, from: day(o.from), to: day(o.to) });
    if (o.noRun) return t('owedNoRun', { month });
    return o.unknown > 0
      ? t('owedUnknown', { month, days: o.unknown })
      : t('owedNoRecord', { month });
  });
  return (
    <p className="text-callout text-warning-ink" data-testid="owed-months">
      {t('owed', { months: months.join('; ') })}
    </p>
  );
}

const monthName = new Intl.DateTimeFormat('en-IN', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

function Open() {
  const t = useNs('offboarding.absenceList');
  const errorText = useExitError();
  const fail = useExitFail();
  const router = useRouter();
  const [q, setQ] = useState('');
  const candidates = trpc.offboarding.absence.candidates.useQuery(undefined, { retry: false });
  const found = trpc.offboarding.candidates.useQuery({ q }, { enabled: q.trim().length >= 2 });
  const open = trpc.offboarding.absence.open.useMutation();
  const start = (personId: string, source: 'alert' | 'manual') =>
    open.mutate(
      { personId, source },
      {
        onSuccess: ({ id }) => {
          toast({ title: t('opened'), tone: 'positive' });
          router.push(`/staff/people/exits/absence/${id}`);
        },
        onError: fail,
      },
    );
  return (
    <Card className="mb-6" data-testid="absence-open">
      <CardHeader title={t('openTitle')} subtitle={t('openSubtitle')} />
      {candidates.isError && <LoadError query={candidates} title={errorText(candidates.error)} />}
      {candidates.data?.noPolicy && <Banner tone="warning" title={t('noPolicy')} />}
      {(candidates.data?.rows.length ?? 0) > 0 && (
        <ul className="mb-4">
          {candidates.data!.rows.map((c) => (
            <Row
              key={c.personId}
              testId="absence-alert"
              actions={
                <Button
                  size="sm"
                  loading={open.isPending}
                  onClick={() => start(c.personId, 'alert')}
                >
                  {t('openCase')}
                </Button>
              }
            >
              <p className="text-body">{c.personName}</p>
              <p className="text-callout text-text-2">
                {t('alert', {
                  days: c.workingDays,
                  date: day(c.absentFrom),
                  asOf: day(c.asOf),
                })}
              </p>
            </Row>
          ))}
        </ul>
      )}
      <PersonPicker
        label={t('findPerson')}
        empty={t('nobody')}
        people={q.trim().length >= 2 ? found.data : undefined}
        query={q}
        onQuery={setQ}
        onPick={(personId) => start(personId, 'manual')}
      />
    </Card>
  );
}
