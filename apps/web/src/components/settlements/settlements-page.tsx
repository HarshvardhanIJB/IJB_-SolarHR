'use client';

import {
  Badge,
  Button,
  Card,
  Combobox,
  DatePicker,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  SegmentedControl,
  Select,
  Skeleton,
  Stagger,
  StatTile,
  toast,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { trpc } from '../../trpc/client';
import {
  DEADLINE_TONE,
  REASONS,
  STATUS_TONE,
  useDayLabel,
  useErrorText,
  useSettlementAccess,
  type SettlementListRow,
} from './hooks';
import { SettlementsSectionNav } from './section-nav';
import { LoadError } from '../load-error';
import { useUrlParam } from '../org/url-params';

/**
 * Final settlements with the deadline tracker: every settlement the person may see, nearest pay-by
 * date first, where it stands and who acts next. No amount appears here. Payroll starts a settlement
 * from the form (until offboarding starts them).
 */
export function SettlementsPage() {
  const t = useTranslations('settlements.list');
  const errorText = useErrorText();
  const access = useSettlementAccess();
  const [filter, setFilter] = useUrlParam<'open' | 'all'>('view', 'open', ['open', 'all']);
  const list = trpc.settlements.settlement.list.useQuery(
    filter === 'open' ? { status: 'open' } : {},
    { retry: false },
  );
  const [starting, setStarting] = useState(false);
  const startButton = useRef<HTMLButtonElement>(null);
  const rows = list.data?.rows ?? [];
  const overdue = rows.filter((r) => r.deadline === 'overdue').length;
  const dueToday = rows.filter((r) => r.deadline === 'due_today').length;
  const open = rows.filter((r) => !['paid', 'cancelled'].includes(r.status)).length;
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          access.open ? (
            <Button
              variant="primary"
              leading={<Plus />}
              ref={startButton}
              onClick={() => setStarting(true)}
              data-testid="start-settlement"
            >
              {t('start')}
            </Button>
          ) : undefined
        }
        tabs={<SettlementsSectionNav inHeader />}
      />
      {list.isLoading && <Skeleton className="h-64" rounded="card" />}
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {list.data && (
        <>
          <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3" data-testid="tracker">
            <StatTile label={t('tracker.open')} value={open} />
            <StatTile label={t('tracker.dueToday')} value={dueToday} />
            <StatTile label={t('tracker.overdue')} value={overdue} />
          </div>
          <div className="mb-4">
            <SegmentedControl
              options={[
                { value: 'open', label: t('filter.open') },
                { value: 'all', label: t('filter.all') },
              ]}
              value={filter}
              onValueChange={setFilter}
              size="sm"
              aria-label={t('filter.label')}
            />
          </div>
          {rows.length === 0 ? (
            <EmptyState
              illustration="documents"
              title={t('emptyTitle')}
              description={t('emptyText')}
            />
          ) : (
            <SettlementRows rows={rows} />
          )}
        </>
      )}
      {starting && (
        <StartDialog
          today={list.data?.today ?? ''}
          onClose={() => {
            setStarting(false);
            // The dialog has no trigger of its own: give focus back to the button that opened it.
            requestAnimationFrame(() => startButton.current?.focus());
          }}
        />
      )}
    </Page>
  );
}

function SettlementRows({ rows }: { rows: SettlementListRow[] }) {
  const t = useTranslations('settlements.list');
  const ts = useTranslations('settlements.status');
  const tr = useTranslations('settlements.reason');
  const td = useTranslations('settlements.deadline');
  const tn = useTranslations('settlements.next');
  const day = useDayLabel();
  return (
    <div data-testid="settlements">
      <Stagger as="ul" className="flex flex-col gap-3" role="list">
        {rows.map((row) => (
          <Card
            key={row.id}
            interactive
            padding="md"
            className="has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-focus"
            data-testid="settlement-row"
            data-status={row.status}
            data-deadline={row.deadline}
          >
            <Link
              href={`/staff/payroll/settlements/${row.id}`}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 outline-none"
            >
              <span className="min-w-0 basis-full sm:basis-0 sm:flex-1">
                <span className="block text-headline sm:truncate">{row.personName}</span>
                <span className="block text-callout text-text-2">
                  {tr(row.reason as 'resignation')} ·{' '}
                  {t('lastDay', { date: day(row.lastWorkingDay) })}
                </span>
                {row.nextAction && !(row.noPayRun && row.nextAction === 'pay') && (
                  <span className="block text-caption text-text-2">{tn(row.nextAction)}</span>
                )}
              </span>
              {row.dueOn && (
                <span className="text-callout text-text-2">
                  {t('dueOn', { date: day(row.dueOn) })}
                </span>
              )}
              <Badge tone={DEADLINE_TONE[row.deadline]}>{td(row.deadline)}</Badge>
              {row.onHold && <Badge tone="warning">{t('onHold')}</Badge>}
              {row.recoverable && <Badge tone="warning">{t('recoverable')}</Badge>}
              {row.noPayRun && <Badge tone="negative">{t('noPayRun')}</Badge>}
              <Badge tone={STATUS_TONE[row.status]}>{ts(row.status)}</Badge>
            </Link>
          </Card>
        ))}
      </Stagger>
    </div>
  );
}

function StartDialog({ today, onClose }: { today: string; onClose: () => void }) {
  const t = useTranslations('settlements.start');
  const tr = useTranslations('settlements.reason');
  const errorText = useErrorText();
  const router = useRouter();
  const utils = trpc.useUtils();
  const [lastDay, setLastDay] = useState<string | null>(today || null);
  const [personId, setPersonId] = useState<string | null>(null);
  const [reason, setReason] = useState<string>('resignation');
  const [served, setServed] = useState('0');
  const [required, setRequired] = useState('');
  const candidates = trpc.settlements.settlement.candidates.useQuery(
    { asOf: lastDay ?? today },
    { retry: false, enabled: !!(lastDay ?? today) },
  );
  const start = trpc.settlements.settlement.start.useMutation({
    onSuccess: (row) => {
      toast({ title: t('started'), tone: 'positive' });
      void utils.settlements.invalidate();
      router.push(`/staff/payroll/settlements/${row.id}`);
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const servedDays = Number(served);
  const requiredDays = required.trim() === '' ? undefined : Number(required);
  const valid =
    !!personId &&
    !!lastDay &&
    Number.isInteger(servedDays) &&
    servedDays >= 0 &&
    (requiredDays === undefined || (Number.isInteger(requiredDays) && requiredDays >= 0));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={t('title')}
        description={t('text')}
        size="md"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!valid}
              loading={start.isPending}
              data-testid="start-confirm"
              onClick={() =>
                personId &&
                lastDay &&
                start.mutate({
                  personId,
                  lastWorkingDay: lastDay,
                  reason: reason as (typeof REASONS)[number],
                  noticeServedDays: servedDays,
                  ...(requiredDays !== undefined ? { noticeRequiredDays: requiredDays } : {}),
                })
              }
            >
              {t('action')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('lastDay')} hint={t('lastDayHint')}>
            <DatePicker
              clearable={false}
              value={lastDay}
              onValueChange={setLastDay}
              {...(today ? { today } : {})}
            />
          </Field>
          <Field label={t('person')}>
            <Combobox
              value={personId}
              onValueChange={setPersonId}
              options={(candidates.data ?? []).map((c) => ({
                value: c.personId,
                label: c.name,
                hint: [c.employeeCode, c.title].filter(Boolean).join(' · '),
              }))}
              placeholder={t('personPlaceholder')}
              searchPlaceholder={t('personSearch')}
              emptyText={t('personEmpty')}
              aria-label={t('person')}
            />
          </Field>
          <Field label={t('reason')}>
            <Select
              value={reason}
              onValueChange={setReason}
              options={REASONS.map((r) => ({ value: r, label: tr(r) }))}
              aria-label={t('reason')}
            />
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label={t('required')} hint={t('requiredHint')}>
              <Input
                inputMode="numeric"
                value={required}
                onChange={(e) => setRequired(e.target.value.replace(/\D/g, ''))}
                data-testid="notice-required"
              />
            </Field>
            <Field label={t('served')}>
              <Input
                inputMode="numeric"
                value={served}
                onChange={(e) => setServed(e.target.value.replace(/\D/g, ''))}
                data-testid="notice-served"
              />
            </Field>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
