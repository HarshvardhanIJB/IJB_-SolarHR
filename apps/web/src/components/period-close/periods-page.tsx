'use client';

import {
  Button,
  Card,
  CardHeader,
  DatePicker,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
  Stagger,
  toast,
} from '@solarhr/ui';
import { ChevronRight, Settings2 } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { AttendanceSectionNav } from '../attendance/section-nav';
import { LoadError } from '../load-error';
import { useOrgToday } from '../org-today';
import { formatDay, useCloseAccess, useErrorText, usePeriodLabel, type SettingsRow } from './hooks';
import { PeriodStatusBadge } from './period-picker';

/** Attendance periods of each legal entity, newest first, and the cycle they are generated from. */
export function PeriodsPage() {
  const t = useTranslations('periodClose.periods');
  const access = useCloseAccess();
  const errorText = useErrorText();
  const label = usePeriodLabel();
  const locale = useLocale();
  const periods = trpc.periodClose.periods.recent.useQuery({ monthsBack: 9 }, { retry: false });
  const settings = trpc.periodClose.settings.list.useQuery(undefined, {
    enabled: access.periods,
    retry: false,
  });
  const entities = trpc.periodClose.periods.entities.useQuery(undefined, {
    enabled: access.periods,
    retry: false,
  });
  const [editing, setEditing] = useState<{
    entityId: string;
    entityName: string;
    current: SettingsRow | null;
  } | null>(null);
  const noAccess = access.ready && !access.periods;
  const currentOf = (entityId: string) =>
    (settings.data ?? []).find((s) => s.legalEntityId === entityId && s.effectiveTo === null) ??
    null;
  const entityName = (id: string) => (entities.data ?? []).find((e) => e.id === id)?.name ?? '';
  const sortedEntities = [...(entities.data ?? [])].sort((x, y) => x.name.localeCompare(y.name));
  const multiple = sortedEntities.length > 1;
  // The legal entity shown is remembered in the address (`?entity=`; `all` for every entity). Until one is
  // chosen: the only entity, or else the first the person can see.
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const wanted = params.get('entity');
  const chosen =
    wanted === 'all' && multiple
      ? 'all'
      : (sortedEntities.find((e) => e.id === wanted)?.id ?? sortedEntities[0]?.id ?? 'all');
  const choose = (value: string) =>
    router.replace(`${pathname}?entity=${value}`, { scroll: false });
  const [showAll, setShowAll] = useState(false);
  // Newest first; periods of the same dates in the order of their legal entities' names (never by id).
  const everyPeriod = [...(periods.data?.periods ?? [])]
    .filter((p) => chosen === 'all' || p.legalEntityId === chosen)
    .sort(
      (a, b) =>
        b.from.localeCompare(a.from) ||
        entityName(a.legalEntityId).localeCompare(entityName(b.legalEntityId)),
    );
  // Only the latest periods first; the rest on request.
  const LATEST = 6;
  const list = showAll ? everyPeriod : everyPeriod.slice(0, LATEST);
  const hidden = everyPeriod.length - list.length;
  const reminderWords = (days: readonly number[]) =>
    new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(
      [...days].sort((x, y) => y - x).map((n) => t('reminderItem', { n })),
    );
  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <AttendanceSectionNav />
      {noAccess && (
        <EmptyState
          illustration="calendar"
          title={t('noAccessTitle')}
          description={t('noAccessText')}
        />
      )}
      {periods.isError && <LoadError query={periods} title={errorText(periods.error)} />}
      {entities.isError && <LoadError query={entities} title={errorText(entities.error)} />}
      {settings.isError && <LoadError query={settings} title={errorText(settings.error)} />}
      {(periods.isLoading || entities.isLoading) && !noAccess && (
        <Skeleton className="h-64" rounded="card" />
      )}

      {!noAccess && multiple && (
        <div className="mb-6 flex flex-wrap items-center gap-2">
          <span id="entity-filter-label" className="text-callout text-text-2">
            {t('entityFilter')}
          </span>
          <Select
            className="w-full sm:w-72"
            aria-label={t('entityFilter')}
            value={chosen}
            onValueChange={(v) => {
              setShowAll(false);
              choose(v);
            }}
            options={[
              ...sortedEntities.map((e) => ({ value: e.id, label: e.name })),
              { value: 'all', label: t('allEntities') },
            ]}
          />
        </div>
      )}

      {!noAccess && (entities.data ?? []).length > 0 && (
        <section aria-labelledby="cycle-heading" className="mb-8 flex flex-col gap-3">
          <h2 id="cycle-heading" className="text-title-3">
            {t('cycleHeading')}
          </h2>
          <div className="grid gap-3 md:grid-cols-2">
            {sortedEntities
              .filter((e) => chosen === 'all' || e.id === chosen)
              .map((entity) => {
                const current = currentOf(entity.id);
                return (
                  <Card key={entity.id} padding="md" data-testid="cycle-card">
                    <CardHeader
                      title={entity.name}
                      subtitle={
                        current
                          ? `${t('cycleText', { day: current.startDay, cutOff: current.cutOffDays })} ${
                              current.reminderDays.length > 0
                                ? t('remindersText', { list: reminderWords(current.reminderDays) })
                                : t('noReminders')
                            }`
                          : t('noCycle')
                      }
                      action={
                        access.cycleManage ? (
                          <Button
                            size="sm"
                            leading={<Settings2 />}
                            onClick={() =>
                              setEditing({ entityId: entity.id, entityName: entity.name, current })
                            }
                          >
                            {current ? t('changeCycle') : t('setCycle')}
                          </Button>
                        ) : undefined
                      }
                    />
                  </Card>
                );
              })}
          </div>
        </section>
      )}

      {!noAccess && periods.data && list.length === 0 && (
        <EmptyState illustration="calendar" title={t('emptyTitle')} description={t('emptyText')} />
      )}
      {list.length > 0 && (
        <section aria-labelledby="periods-heading" className="flex flex-col gap-3">
          <h2 id="periods-heading" className="text-title-3">
            {t('periodsHeading')}
          </h2>
          <Stagger as="ul" className="flex flex-col gap-2" itemClassName="list-none">
            {list.map((p) => (
              <Card key={p.id} padding="none" data-testid="period-row">
                <Link
                  href={`/staff/attendance/periods/${p.id}`}
                  className="flex flex-wrap items-center gap-3 rounded-card px-4 py-3 outline-none hover:bg-hover focus-visible:ring-3 focus-visible:ring-accent"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-headline">{label(p.from, p.to)}</span>
                    <span className="block text-callout text-text-2">
                      {chosen === 'all' && multiple ? `${entityName(p.legalEntityId)} · ` : ''}
                      {t('cutOff', { date: formatDay(p.cutOffDate, locale) })}
                    </span>
                  </span>
                  <PeriodStatusBadge status={p.status} />
                  <ChevronRight aria-hidden="true" className="size-4 text-text-3" />
                </Link>
              </Card>
            ))}
          </Stagger>
          {(hidden > 0 || (showAll && everyPeriod.length > LATEST)) && (
            <div>
              <Button
                size="sm"
                aria-expanded={showAll}
                onClick={() => setShowAll((v) => !v)}
                data-testid="show-earlier"
              >
                {showAll ? t('showLatest') : t('showEarlier', { count: hidden })}
              </Button>
            </div>
          )}
        </section>
      )}
      {editing && <CycleDialog {...editing} onClose={() => setEditing(null)} />}
    </Page>
  );
}

function CycleDialog({
  entityId,
  entityName,
  current,
  onClose,
}: {
  entityId: string;
  entityName: string;
  current: SettingsRow | null;
  onClose: () => void;
}) {
  const t = useTranslations('periodClose.periods');
  const errorText = useErrorText();
  const orgToday = useOrgToday();
  const utils = trpc.useUtils();
  const [from, setFrom] = useState('');
  const [startDay, setStartDay] = useState(current ? String(current.startDay) : '');
  const [cutOff, setCutOff] = useState(current ? String(current.cutOffDays) : '');
  const [reminders, setReminders] = useState(current ? current.reminderDays.join(', ') : '');
  const save = trpc.periodClose.settings.save.useMutation({
    onSuccess: () => {
      toast({ title: t('savedToast'), tone: 'positive' });
      void utils.periodClose.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const parsedReminders = reminders
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
    .map(Number);
  const valid =
    /^\d{4}-\d{2}-\d{2}$/.test(from) &&
    Number.isInteger(Number(startDay)) &&
    startDay !== '' &&
    cutOff !== '' &&
    parsedReminders.every((n) => Number.isInteger(n) && n >= 0);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('dialogTitle', { name: entityName })}
        description={t('dialogText')}
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={save.isPending}
              disabled={!valid}
              onClick={() =>
                save.mutate({
                  legalEntityId: entityId,
                  effectiveFrom: from,
                  startDay: Number(startDay),
                  cutOffDays: Number(cutOff),
                  reminderDays: parsedReminders,
                })
              }
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('fromLabel')} hint={t('fromHint')}>
            <DatePicker
              value={from || null}
              onValueChange={(d) => setFrom(d ?? '')}
              today={orgToday}
            />
          </Field>
          <Field label={t('startDayLabel')} hint={t('startDayHint')}>
            <Input
              inputMode="numeric"
              autoComplete="off"
              value={startDay}
              onChange={(e) => setStartDay(e.target.value)}
            />
          </Field>
          <Field label={t('cutOffLabel')} hint={t('cutOffHint')}>
            <Input
              inputMode="numeric"
              autoComplete="off"
              value={cutOff}
              onChange={(e) => setCutOff(e.target.value)}
            />
          </Field>
          <Field label={t('remindersLabel')} hint={t('remindersHint')}>
            <Input
              value={reminders}
              onChange={(e) => setReminders(e.target.value)}
              spellCheck={false}
              autoComplete="off"
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}
