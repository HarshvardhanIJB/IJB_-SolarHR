'use client';

import {
  Badge,
  Button,
  Card,
  CardHeader,
  DatePicker,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  MonthPicker,
  Page,
  PageHeader,
  Select,
  Skeleton,
  StatTile,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useErrorText, useMoney, useMonthLabel, useSettlementAccess } from './hooks';
import { RevealGate } from './reveal';
import { SettlementsSectionNav } from './section-nav';
import { LoadError } from '../load-error';
import { useOrgToday } from '../org-today';

const ALL = 'all';
const previousMonth = (date: string) => {
  const [y, m] = date.split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};

/**
 * Gratuity: who is eligible, their service and the liability on a date (the gratuity if service ended
 * that day), by legal entity; and the monthly provision, which payroll computes per entity and month
 * and which reaches that month's payroll journal. Gratuity is paid in a final settlement.
 */
export function GratuityPage() {
  const t = useTranslations('settlements.gratuity');
  const errorText = useErrorText();
  const access = useSettlementAccess();
  const money = useMoney();
  const today = trpc.settlements.settlement.today.useQuery(undefined, { retry: false });
  const [asOf, setAsOf] = useState<string | null>(null);
  const date = asOf ?? today.data ?? null;
  const [entity, setEntity] = useState(ALL);
  // Each person's wage and liability open with a reason (logged); the totals are always shown.
  const [reason, setReason] = useState<string | null>(null);
  const overview = trpc.settlements.gratuity.overview.useQuery(
    {
      asOf: date ?? undefined,
      ...(entity === ALL ? {} : { legalEntityId: entity }),
      ...(reason ? { reveal: { reason } } : {}),
    },
    // A revealed fetch is logged: no refetch on focus or reconnect.
    { retry: false, enabled: !!date, refetchOnWindowFocus: false, refetchOnReconnect: false },
  );
  const rows = useMemo(() => overview.data?.rows ?? [], [overview.data]);
  const liability = BigInt(overview.data?.totals.liability ?? '0');
  const eligible = overview.data?.totals.eligible ?? 0;
  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <SettlementsSectionNav />
      <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label={t('asOf')}>
          <DatePicker
            clearable={false}
            value={date}
            onValueChange={setAsOf}
            {...(today.data ? { today: today.data } : {})}
          />
        </Field>
        <Field label={t('entity')}>
          <Select
            value={entity}
            onValueChange={setEntity}
            options={[
              { value: ALL, label: t('allEntities') },
              ...(overview.data?.entities ?? []).map((e) => ({ value: e.id, label: e.name })),
            ]}
            aria-label={t('entity')}
          />
        </Field>
      </div>
      {(overview.isLoading || today.isLoading) && <Skeleton className="h-64" rounded="card" />}
      {overview.isError && <LoadError query={overview} title={errorText(overview.error)} />}
      {overview.data && (
        <div className="flex flex-col gap-6">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" data-testid="gratuity-totals">
            <StatTile label={t('people')} value={rows.length} />
            <StatTile label={t('eligibleCount')} value={eligible} />
            {/* One person's liability stays hidden until a reason is given. */}
            <StatTile
              label={t('liability')}
              value={liability}
              format={(v) =>
                overview.data?.totals.liability === null ? t('masked') : money(String(v))
              }
            />
          </div>
          {rows.length === 0 ? (
            <EmptyState
              illustration="people"
              title={t('emptyTitle')}
              description={t('emptyText')}
            />
          ) : (
            <>
              {!overview.data?.revealed && (
                <RevealGate
                  testId="reveal-gratuity"
                  title={t('revealTitle')}
                  onReveal={setReason}
                />
              )}
              <Card padding="none" data-testid="gratuity-table">
                <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={t('title')}>
                  <table className="w-full min-w-[640px] text-callout">
                    <caption className="sr-only">{t('title')}</caption>
                    <thead>
                      <tr className="border-b border-border text-left text-text-2">
                        <th scope="col" className="px-4 py-2 font-medium">
                          {t('name')}
                        </th>
                        <th scope="col" className="px-4 py-2 font-medium">
                          {t('service')}
                        </th>
                        <th scope="col" className="px-4 py-2 font-medium">
                          {t('status')}
                        </th>
                        <th scope="col" className="px-4 py-2 text-right font-medium">
                          {t('lastWage')}
                        </th>
                        <th scope="col" className="px-4 py-2 text-right font-medium">
                          {t('liabilityColumn')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {rows.map((r) => (
                        <tr key={r.personId} data-testid="gratuity-row" data-eligible={r.eligible}>
                          <th scope="row" className="px-4 py-2 text-left font-normal">
                            <span className="block">{r.name}</span>
                            {r.employeeCode && (
                              <span className="block text-caption text-text-2">
                                {r.employeeCode}
                              </span>
                            )}
                          </th>
                          <td className="px-4 py-2">
                            {t('serviceValue', { years: r.completedYears, months: r.extraMonths })}
                            {r.fixedTerm && (
                              <span className="block text-caption text-text-2">
                                {t('fixedTerm')}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2">
                            <Badge tone={r.eligible ? 'positive' : 'neutral'}>
                              {r.eligible ? t('eligible') : t('notYet')}
                            </Badge>
                          </td>
                          <td className="num px-4 py-2 text-right">
                            {!r.hasWage
                              ? t('noWage')
                              : r.lastWage
                                ? money(r.lastWage)
                                : t('masked')}
                          </td>
                          <td className="num px-4 py-2 text-right">
                            {!r.hasWage
                              ? t('noWage')
                              : r.liability
                                ? money(r.liability)
                                : t('masked')}
                            {r.ceilingReached && (
                              <span className="block text-caption text-text-2">{t('ceiling')}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </>
          )}
          <Accruals
            entities={overview.data.entities}
            today={today.data ?? null}
            canAccrue={access.gratuityAccrue}
          />
        </div>
      )}
    </Page>
  );
}

function Accruals({
  entities,
  today,
  canAccrue,
}: {
  entities: { id: string; name: string }[];
  today: string | null;
  canAccrue: boolean;
}) {
  const t = useTranslations('settlements.gratuity.accrual');
  const errorText = useErrorText();
  const money = useMoney();
  const month = useMonthLabel();
  const orgToday = useOrgToday();
  const utils = trpc.useUtils();
  const list = trpc.settlements.gratuity.accruals.useQuery(undefined, { retry: false });
  const [entity, setEntity] = useState('');
  const [monthValue, setMonth] = useState('');
  const chosenEntity = entity || entities[0]?.id || '';
  const chosenMonth = monthValue || (today ? previousMonth(today) : '');
  // A month whose payroll is locked changes only as a correction with a reason (logged).
  const [correcting, setCorrecting] = useState<{ legalEntityId: string; month: string } | null>(
    null,
  );
  const [why, setWhy] = useState('');
  const accrue = trpc.settlements.gratuity.accrue.useMutation({
    onSuccess: () => {
      toast({ title: t('done'), tone: 'positive' });
      setCorrecting(null);
      setWhy('');
      void utils.settlements.gratuity.invalidate();
    },
    onError: (error, variables) => {
      if (error.message === 'errors.settlements.monthLocked' && !variables.correction)
        setCorrecting({ legalEntityId: variables.legalEntityId, month: variables.month });
      else toast({ title: errorText(error), tone: 'negative' });
    },
  });
  return (
    <Card padding="md" data-testid="accruals">
      <CardHeader title={t('title')} subtitle={t('subtitle')} />
      {canAccrue && entities.length > 0 && (
        <div className="mb-4 grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_1fr_auto]">
          <Field label={t('entity')}>
            <Select
              value={chosenEntity}
              onValueChange={setEntity}
              options={entities.map((e) => ({ value: e.id, label: e.name }))}
              aria-label={t('entity')}
            />
          </Field>
          <Field label={t('month')}>
            <MonthPicker
              clearable={false}
              value={chosenMonth || null}
              onValueChange={(m) => setMonth(m ?? '')}
              today={today ?? orgToday}
            />
          </Field>
          <Button
            disabled={!chosenEntity || !/^\d{4}-\d{2}$/.test(chosenMonth)}
            loading={accrue.isPending}
            onClick={() =>
              accrue.mutate({ legalEntityId: chosenEntity, month: `${chosenMonth}-01` })
            }
            data-testid="accrue"
          >
            {t('compute')}
          </Button>
        </div>
      )}
      {correcting && (
        <Dialog open onOpenChange={(o) => !o && setCorrecting(null)}>
          <DialogContent
            title={t('correction.title')}
            description={t('correction.text')}
            size="sm"
            footer={
              <>
                <Button onClick={() => setCorrecting(null)}>{t('correction.close')}</Button>
                <Button
                  variant="primary"
                  disabled={why.trim().length < 3}
                  loading={accrue.isPending}
                  onClick={() =>
                    accrue.mutate({ ...correcting, correction: { reason: why.trim() } })
                  }
                  data-testid="accrual-correction-confirm"
                >
                  {t('correction.action')}
                </Button>
              </>
            }
          >
            <Field label={t('correction.label')}>
              <Textarea
                value={why}
                onChange={(e) => setWhy(e.target.value)}
                maxLength={200}
                rows={3}
                data-testid="accrual-correction-reason"
              />
            </Field>
          </DialogContent>
        </Dialog>
      )}
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {list.data && list.data.length === 0 && (
        <p className="text-callout text-text-2">{t('none')}</p>
      )}
      {list.data && list.data.length > 0 && (
        <ul className="divide-y divide-border">
          {list.data.map((a) => (
            <li
              key={a.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2"
              data-testid="accrual-row"
            >
              <span className="min-w-0 flex-1">
                <span className="block text-body">{month(a.month, true)}</span>
                <span className="block text-caption text-text-2">
                  {a.entityName} · {t('people', { count: a.people })}
                </span>
              </span>
              <span className="num text-right">
                <span className="block font-medium">{money(a.accrual)}</span>
                <span className="block text-caption text-text-2">
                  {t('closing', { amount: money(a.closing) })}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
