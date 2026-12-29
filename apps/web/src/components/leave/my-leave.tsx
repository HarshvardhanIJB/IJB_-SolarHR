'use client';

import {
  Badge,
  Button,
  Card,
  CountUp,
  EmptyState,
  Page,
  PageHeader,
  Sheet,
  SheetContent,
  Skeleton,
  SkeletonText,
} from '@solarhr/ui';
import { formatDays } from '@solarhr/module-leave/client';
import { CalendarPlus, Clock, Info } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { ApplySheet, type ApplyPreset } from './apply-sheet';
import { EncashSection } from './encash-section';
import { ExplainStep } from './explain';
import {
  formatDay,
  toDays,
  useAccess,
  useErrorText,
  type BalanceView,
  type RequestRow,
} from './hooks';
import { RequestSheet } from './request-sheet';
import { LeaveSectionNav } from './section-nav';
import { LoadError } from '../load-error';

/** A request that is waiting on somebody else is quiet; attention only for what needs the person. */
const ROW_TONE = {
  pending: 'neutral',
  approved: 'positive',
  rejected: 'negative',
  withdrawn: 'neutral',
  sent_back: 'warning',
  cancelled: 'neutral',
} as const;

/**
 * "My leave" (LVE-04), phone first: balances with the rule that produced them, a button to apply, my
 * requests (upcoming first), and the holidays at my place with the optional ones to choose from.
 */
export function MyLeave() {
  const t = useTranslations('leave.me');
  const th = useTranslations('leave.holidays');
  const locale = useLocale();
  const access = useAccess();
  const errorText = useErrorText();
  const today = useOrgToday();
  const balances = trpc.leave.me.balances.useQuery(undefined, { retry: false });
  const personId = balances.data?.personId;
  const requests = trpc.leave.requests.list.useQuery(
    { personId: personId ?? '00000000-0000-4000-8000-000000000000' },
    { enabled: personId !== undefined, retry: false },
  );
  // The server's own date (the organisation's clock, also the fixed clock of browser tests) decides the year shown.
  const serverToday = balances.data?.today ?? null;
  const asOf = serverToday ?? today;
  const holidays = trpc.leave.me.holidays.useQuery(
    { year: Number(asOf.slice(0, 4)) },
    { enabled: serverToday !== null, retry: false },
  );
  const [applying, setApplying] = useState<ApplyPreset | null>(null);
  const [explaining, setExplaining] = useState<BalanceView | null>(null);
  const [open, setOpen] = useState<RequestRow | null>(null);
  // The balances request names the person and gives the server's date: without it the sections below cannot ask.
  const balancesFailed = balances.data === undefined && balances.isError;
  const noPerson =
    balances.isError && /noPerson/.test(String((balances.error as { message?: string }).message));

  const tracked = useMemo(
    () => (balances.data?.balances ?? []).filter((b) => b.tracked && b.eligible),
    [balances.data],
  );
  const rows = requests.data ?? [];
  const current = rows.filter(
    (r) =>
      ['pending', 'sent_back'].includes(r.status) ||
      (r.status === 'approved' && r.phase !== 'past') ||
      // A paper still owed keeps the request at the top until it is filed.
      r.fitnessDue !== null,
  );
  const history = rows.filter((r) => !current.includes(r));
  const optionalLeft = (holidays.data ?? []).filter((h) => h.kind === 'optional');

  return (
    <Page width="reading" register="personal">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          access.apply && !noPerson ? (
            <Button
              variant="primary"
              leading={<CalendarPlus />}
              onClick={() => setApplying({})}
              data-testid="apply-leave"
            >
              {t('apply')}
            </Button>
          ) : undefined
        }
        tabs={<LeaveSectionNav inHeader />}
      />
      {noPerson ? (
        <EmptyState
          illustration="people"
          title={t('noPersonTitle')}
          description={t('noPersonText')}
        />
      ) : (
        <div className="flex flex-col gap-10">
          {balances.isError && <LoadError query={balances} title={errorText(balances.error)} />}

          <section aria-labelledby="my-balances" className="flex flex-col gap-3">
            <h2 id="my-balances" className="text-title-2">
              {t('balances')}
            </h2>
            {balances.isLoadingError ? null : balances.isLoading ? (
              <Card padding="none" className="flex flex-col gap-6 p-4">
                {Array.from({ length: 4 }, (_, i) => (
                  <Skeleton key={i} className="h-12 w-full" />
                ))}
              </Card>
            ) : balances.isSuccess && tracked.length === 0 ? (
              <p className="text-callout text-text-2">{t('noBalances')}</p>
            ) : (
              <Card padding="none">
                <ul className="divide-y divide-border" data-testid="balances">
                  {tracked.map((b) => (
                    <li key={b.leaveTypeId}>
                      <button
                        type="button"
                        onClick={() => setExplaining(b)}
                        data-testid={`balance-${b.code}`}
                        className="flex w-full flex-col gap-1 px-4 py-3 text-left hover:bg-row-hover focus-visible:-outline-offset-2"
                      >
                        <span className="flex w-full items-baseline justify-between gap-3">
                          <span className="min-w-0 break-words text-headline">{b.name}</span>
                          <span className="shrink-0 text-right">
                            <span
                              className="num text-title-2"
                              data-testid={`balance-days-${b.code}`}
                            >
                              <CountUp
                                value={b.availableMilli}
                                format={(n) => formatDays(Number(n))}
                              />
                            </span>{' '}
                            <span className="text-callout text-text-2">
                              {t('available', { days: toDays(b.availableMilli) })}
                            </span>
                          </span>
                        </span>
                        {b.pendingMilli > 0 && (
                          <span className="text-callout text-text-2">
                            {t('waiting', { days: toDays(b.pendingMilli) })}
                          </span>
                        )}
                        {b.expiring[0] && (
                          <span className="text-callout text-text-2">
                            {t('expires', {
                              days: toDays(b.expiring[0].remainingMilli),
                              date: formatDay(b.expiring[0].expiresOn, locale, 'full'),
                            })}
                          </span>
                        )}
                        <span className="text-callout text-accent-ink underline underline-offset-4">
                          {t('howCalculated')}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
          </section>

          {/* Both sections below need the person and the server's date from the balances request: until it
              has answered they wait, and if it failed they say nothing (its error and retry are at the top). */}
          {!balancesFailed && (
            <section aria-labelledby="my-requests" className="flex flex-col gap-3">
              <h2 id="my-requests" className="text-title-2">
                {t('requests')}
              </h2>
              {requests.isLoadingError ? (
                <LoadError query={requests} />
              ) : requests.isPending ? (
                <SkeletonText lines={4} />
              ) : requests.isSuccess && rows.length === 0 ? (
                <EmptyState
                  compact
                  illustration="inbox"
                  title={t('noRequestsTitle')}
                  description={t('noRequestsText')}
                  action={
                    access.apply ? (
                      <Button variant="primary" onClick={() => setApplying({})}>
                        {t('apply')}
                      </Button>
                    ) : undefined
                  }
                />
              ) : (
                <>
                  <RequestList
                    label={t('upcoming')}
                    rows={current}
                    onOpen={setOpen}
                    testId="upcoming-requests"
                  />
                  <RequestList
                    label={t('history')}
                    rows={history}
                    onOpen={setOpen}
                    testId="past-requests"
                  />
                </>
              )}
            </section>
          )}

          {!balancesFailed && (
            <section
              aria-labelledby="my-holidays"
              className="flex flex-col gap-3"
              data-testid="holidays-section"
            >
              <h2 id="my-holidays" className="text-title-2">
                {t('holidays', { year: asOf.slice(0, 4) })}
              </h2>
              {holidays.isLoadingError ? (
                <LoadError query={holidays} />
              ) : holidays.isPending ? (
                <SkeletonText lines={3} />
              ) : holidays.isSuccess && (holidays.data ?? []).length === 0 ? (
                <p className="text-callout text-text-2">{t('noHolidays')}</p>
              ) : (
                <Card padding="none">
                  <ul className="divide-y divide-border">
                    {(holidays.data ?? []).map((h) => (
                      <li key={h.id} className="flex items-center justify-between gap-3 px-4 py-3">
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate text-body">{h.label}</span>
                          <span className="num text-callout text-text-2">
                            {formatDay(h.date, locale, 'long')}
                          </span>
                        </span>
                        {h.kind === 'optional' ? (
                          <Button
                            size="sm"
                            disabled={!access.apply || h.date < asOf}
                            onClick={() => {
                              const oh = (balances.data?.balances ?? []).find(
                                (b) => b.category === 'optional_holiday',
                              );
                              if (oh) setApplying({ leaveTypeId: oh.leaveTypeId, date: h.date });
                            }}
                            aria-label={th('pickFor', { name: h.label })}
                          >
                            {th('pick')}
                          </Button>
                        ) : (
                          <Badge tone="neutral" icon={false}>
                            {th('fixed')}
                          </Badge>
                        )}
                      </li>
                    ))}
                  </ul>
                  {optionalLeft.length > 0 && (
                    <p className="border-t border-border px-4 py-3 text-callout text-text-2">
                      {th('optionalNote')}
                    </p>
                  )}
                </Card>
              )}
            </section>
          )}
        </div>
      )}

      {access.encash && !noPerson && <EncashSection />}
      {applying && balances.data && (
        <ApplySheet
          types={balances.data.balances}
          today={asOf}
          preset={applying}
          onClose={() => setApplying(null)}
        />
      )}
      {explaining && personId && (
        <LedgerSheet balance={explaining} onClose={() => setExplaining(null)} />
      )}
      {open && <RequestSheet request={open} own onClose={() => setOpen(null)} />}
    </Page>
  );
}

function RequestList({
  label,
  rows,
  onOpen,
  testId,
}: {
  label: string;
  rows: RequestRow[];
  onOpen: (r: RequestRow) => void;
  testId: string;
}) {
  const t = useTranslations('leave.request');
  const locale = useLocale();
  if (rows.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-headline text-text-2">{label}</h3>
      <Card padding="none">
        <ul className="divide-y divide-border" data-testid={testId}>
          {rows.map((r) => {
            const last = r.effectiveTo ?? r.toDate;
            return (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => onOpen(r)}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-row-hover focus-visible:-outline-offset-2"
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-body font-medium">{r.typeName}</span>
                    <span className="num text-callout text-text-2">
                      {r.fromDate === last
                        ? formatDay(r.fromDate, locale, 'full')
                        : `${formatDay(r.fromDate, locale)} – ${formatDay(last, locale, 'full')}`}
                      {' · '}
                      {t('daysValue', { days: toDays(r.milliDays) })}
                    </span>
                  </span>
                  {r.fitnessDue ? (
                    <Badge tone={r.fitnessDue.overdue ? 'negative' : 'warning'} icon={false}>
                      {t('fitnessOwed')}
                    </Badge>
                  ) : (
                    <Badge
                      tone={ROW_TONE[r.status as keyof typeof ROW_TONE]}
                      {...(r.status === 'pending' ? { icon: <Clock aria-hidden="true" /> } : {})}
                    >
                      {t(`states.${r.status as 'pending'}`)}
                    </Badge>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </Card>
    </div>
  );
}

/** "How this was calculated": every ledger entry of one leave type with the rule that produced it. */
function LedgerSheet({ balance, onClose }: { balance: BalanceView; onClose: () => void }) {
  const t = useTranslations('leave.ledger');
  const locale = useLocale();
  const ledger = trpc.leave.me.ledger.useQuery(
    { leaveTypeId: balance.leaveTypeId },
    { retry: false },
  );
  const errorText = useErrorText();
  const access = useAccess();
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        title={t('title', { name: balance.name })}
        description={t('subtitle')}
        size="lg"
      >
        {ledger.isLoading && <SkeletonText lines={6} />}
        {ledger.isError && <LoadError query={ledger} title={errorText(ledger.error)} />}
        {ledger.data && ledger.data.length === 0 && (
          <p className="text-callout text-text-2">{t('empty')}</p>
        )}
        <ol
          className="flex flex-col divide-y divide-border rounded-control"
          data-testid="ledger"
          tabIndex={0}
          aria-label={t('title', { name: balance.name })}
        >
          {(ledger.data ?? []).map((entry) => (
            <li key={entry.id} className="py-3">
              <div className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2">
                  <Badge tone={entry.milliDays > 0 ? 'positive' : 'neutral'} icon={false}>
                    {t(`kinds.${entry.kind as 'credit'}`)}
                  </Badge>
                  <span className="num text-callout text-text-2">
                    {formatDay(entry.effectiveOn, locale, 'full')}
                  </span>
                </span>
                <span className="num text-body font-medium">
                  {entry.milliDays > 0 ? '+' : ''}
                  {formatDays(entry.milliDays)}
                </span>
              </div>
              <ul className="mt-2 flex flex-col gap-1.5 text-callout">
                {entry.explanation.map((step, index) => (
                  <li key={index} className="flex gap-2">
                    <Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-text-3" />
                    <ExplainStep step={step} rules={entry.rules} showId={access.policy} />
                  </li>
                ))}
              </ul>
              <p className="num mt-2 text-caption text-text-2">
                {t('running', { days: toDays(entry.runningMilli) })}
              </p>
            </li>
          ))}
        </ol>
      </SheetContent>
    </Sheet>
  );
}
