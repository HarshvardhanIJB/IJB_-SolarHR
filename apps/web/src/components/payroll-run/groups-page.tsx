'use client';

import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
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
  toast,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useOrgToday } from '../org-today';
import { useDayLabel, useErrorText, useRunAccess, type GroupView } from './hooks';
import { PayrollSectionNav } from './section-nav';
import { useAsk } from './use-ask';

type Version = NonNullable<GroupView['current']>;

/** Pay groups: who is paid together, when, and which attendance period supplies loss of pay. */
export function GroupsPage() {
  const t = useTranslations('payrollRun.groups');
  const errorText = useErrorText();
  const access = useRunAccess();
  const groups = trpc.payrollRun.groups.list.useQuery(undefined, { retry: false });
  const [editing, setEditing] = useState<{ group: GroupView | null } | null>(null);
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          access.groupManage ? (
            <Button
              variant="primary"
              leading={<Plus />}
              onClick={() => setEditing({ group: null })}
              data-testid="new-group"
            >
              {t('new')}
            </Button>
          ) : undefined
        }
      />
      <PayrollSectionNav />
      {groups.isLoading && <Skeleton className="h-48" rounded="card" />}
      {groups.isError && <LoadError query={groups} title={errorText(groups.error)} />}
      {groups.data && groups.data.length === 0 && (
        <EmptyState illustration="people" title={t('empty')} />
      )}
      <ul className="flex flex-col gap-3" data-testid="groups">
        {(groups.data ?? []).map((g) => (
          <GroupCard
            key={g.id}
            group={g}
            canManage={access.groupManage}
            onEdit={() => setEditing({ group: g })}
          />
        ))}
      </ul>
      {editing && <GroupDialog group={editing.group} onClose={() => setEditing(null)} />}
    </Page>
  );
}

function useRuleWords() {
  const t = useTranslations('payrollRun.groups');
  const tx = t as unknown as (key: string, values?: Record<string, string | number>) => string;
  return {
    payDate: (v: Pick<Version, 'payDateKind' | 'payDateValue'>) =>
      tx(`rule.${v.payDateKind}`, { day: v.payDateValue ?? 0, days: v.payDateValue ?? 0 }),
    attendance: (v: Pick<Version, 'attendanceRule'>) =>
      t(`attendanceRule.${v.attendanceRule}` as never),
    who: (v: Pick<Version, 'narrowing'>) =>
      v.narrowing.gradeCodes?.length
        ? t('grades', { grades: v.narrowing.gradeCodes.join(', ') })
        : t('everyone'),
  };
}

function GroupCard({
  group,
  canManage,
  onEdit,
}: {
  group: GroupView;
  canManage: boolean;
  onEdit: () => void;
}) {
  const t = useTranslations('payrollRun.groups');
  const day = useDayLabel();
  const words = useRuleWords();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const update = trpc.payrollRun.groups.update.useMutation({
    onSuccess: () => void utils.payrollRun.groups.invalidate(),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const v = group.current;
  const switching = useAsk<true>();
  return (
    <li>
      <Card padding="md" data-testid="group" data-code={group.code}>
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-headline">{group.name}</h2>
            <p className="text-callout text-text-2">
              {group.entityName} · {group.code}
            </p>
          </div>
          {!group.active && <Badge tone="neutral">{t('inactive')}</Badge>}
          {canManage && (
            <>
              <Button size="sm" onClick={onEdit} data-testid="change-settings">
                {t('change')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  group.active
                    ? switching.ask(true)
                    : update.mutate({ payGroupId: group.id, active: true })
                }
              >
                {group.active ? t('switchOff') : t('switchOn')}
              </Button>
            </>
          )}
          <ConfirmDialog
            open={switching.asked !== null}
            onOpenChange={switching.onOpenChange}
            title={t('switchOffTitle', { name: group.name })}
            description={t('switchOffText')}
            confirmLabel={t('switchOff')}
            cancelLabel={t('keepOn')}
            destructive
            onConfirm={() => update.mutate({ payGroupId: group.id, active: false })}
          />
        </div>
        {v && (
          <dl className="mt-4 grid gap-3 sm:grid-cols-3">
            <div>
              <dt className="text-caption text-text-2">{t('payDate')}</dt>
              <dd className="text-body">{words.payDate(v)}</dd>
            </div>
            <div>
              <dt className="text-caption text-text-2">{t('attendance')}</dt>
              <dd className="text-body">{words.attendance(v)}</dd>
            </div>
            <div>
              <dt className="text-caption text-text-2">{t('narrowing')}</dt>
              <dd className="text-body">{words.who(v)}</dd>
            </div>
          </dl>
        )}
        {v && <p className="mt-3 text-callout text-text-2">{t('attendanceHelp')}</p>}
        {group.versions.length > 1 && (
          <details className="mt-3">
            <summary className="cursor-pointer text-callout text-accent-ink">
              {t('history')}
            </summary>
            <ul className="mt-2 flex flex-col gap-1 text-callout text-text-2">
              {group.versions.map((ver) => (
                <li key={ver.id}>
                  {t('from', { date: day(ver.effectiveFrom) })}: {words.payDate(ver)} ·{' '}
                  {words.attendance(ver)}
                </li>
              ))}
            </ul>
          </details>
        )}
      </Card>
    </li>
  );
}

const PAY_KINDS = ['last_day', 'day_of_month', 'days_after_end'] as const;
const ATTENDANCE = ['period_ending_in_month', 'period_starting_in_month'] as const;

function GroupDialog({ group, onClose }: { group: GroupView | null; onClose: () => void }) {
  const t = useTranslations('payrollRun.groups');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const orgToday = useOrgToday();
  const clock = trpc.payrollRun.clock.useQuery(undefined, { retry: false });
  const entities = trpc.payrollRun.groups.entities.useQuery(undefined, {
    retry: false,
    enabled: !group,
  });
  const current = group?.current ?? null;
  const [entityId, setEntityId] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState(group?.name ?? '');
  const [from, setFrom] = useState('');
  const [kind, setKind] = useState<(typeof PAY_KINDS)[number]>(
    (current?.payDateKind as (typeof PAY_KINDS)[number]) ?? 'last_day',
  );
  const [value, setValue] = useState(
    String(current?.payDateValue ?? (current?.payDateKind === 'days_after_end' ? 5 : 28)),
  );
  const [rule, setRule] = useState<(typeof ATTENDANCE)[number]>(
    (current?.attendanceRule as (typeof ATTENDANCE)[number]) ?? 'period_ending_in_month',
  );
  const [grades, setGrades] = useState(current?.narrowing.gradeCodes?.join(', ') ?? '');
  const effectiveFrom = from || clock.data?.today || '';
  const entity = entityId || entities.data?.[0]?.id || '';
  const done = () => {
    toast({ title: t('form.saved'), tone: 'positive' });
    void utils.payrollRun.groups.invalidate();
    onClose();
  };
  const onError = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const create = trpc.payrollRun.groups.create.useMutation({ onSuccess: done, onError });
  const save = trpc.payrollRun.groups.saveSettings.useMutation({ onSuccess: done, onError });
  const settings = {
    effectiveFrom,
    payDate:
      kind === 'last_day'
        ? ({ kind: 'last_day' } as const)
        : kind === 'day_of_month'
          ? ({ kind: 'day_of_month', day: Number(value) } as const)
          : ({ kind: 'days_after_end', days: Number(value) } as const),
    attendanceRule: rule,
    ...(grades.trim()
      ? {
          narrowing: {
            gradeCodes: grades
              .split(',')
              .map((g) => g.trim())
              .filter(Boolean),
          },
        }
      : {}),
  };
  const ready =
    !!effectiveFrom &&
    (group ? true : !!entity && code.trim().length > 1 && name.trim().length > 1);
  const submit = () =>
    group
      ? save.mutate({ payGroupId: group.id, settings })
      : create.mutate({ legalEntityId: entity, code: code.trim(), name: name.trim(), settings });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={group ? t('form.titleChange', { name: group.name }) : t('form.titleNew')}
        description={t('form.text')}
        size="md"
        footer={
          <>
            <Button onClick={onClose}>{t('form.cancel')}</Button>
            <Button
              variant="primary"
              disabled={!ready}
              loading={create.isPending || save.isPending}
              onClick={submit}
              data-testid="save-group"
            >
              {t('form.action')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {!group && (
            <>
              <Field label={t('entity')}>
                {entities.data && entities.data.length === 0 ? (
                  <p className="text-callout text-text-2">{t('noEntity')}</p>
                ) : (
                  <Select
                    value={entity}
                    onValueChange={setEntityId}
                    options={(entities.data ?? []).map((e) => ({ value: e.id, label: e.name }))}
                    aria-label={t('entity')}
                  />
                )}
              </Field>
              <Field label={t('code')}>
                <Input
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  maxLength={30}
                  spellCheck={false}
                  autoComplete="off"
                />
              </Field>
              <Field label={t('name')}>
                <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
              </Field>
            </>
          )}
          <Field label={t('form.effectiveFrom')}>
            <DatePicker
              value={effectiveFrom || null}
              onValueChange={(d) => setFrom(d ?? '')}
              today={clock.data?.today ?? orgToday}
            />
          </Field>
          <Field label={t('form.payDateKind')}>
            <Select
              value={kind}
              onValueChange={(v) => setKind(v as (typeof PAY_KINDS)[number])}
              options={PAY_KINDS.map((k) => ({
                value: k,
                label: (t as unknown as (key: string, values?: Record<string, string>) => string)(
                  `rule.${k}`,
                  { day: '…', days: '…' },
                ),
              }))}
              aria-label={t('form.payDateKind')}
            />
          </Field>
          {kind !== 'last_day' && (
            <Field label={kind === 'day_of_month' ? t('form.payDay') : t('form.payDays')}>
              <Input
                type="number"
                min={kind === 'day_of_month' ? 1 : 0}
                max={kind === 'day_of_month' ? 28 : 60}
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            </Field>
          )}
          <Field label={t('form.attendanceRule')} hint={t('attendanceHelp')}>
            <Select
              value={rule}
              onValueChange={(v) => setRule(v as (typeof ATTENDANCE)[number])}
              options={ATTENDANCE.map((r) => ({ value: r, label: t(`attendanceRule.${r}`) }))}
              aria-label={t('form.attendanceRule')}
            />
          </Field>
          <Field label={t('form.grades')} hint={t('form.gradesHint')}>
            <Input
              value={grades}
              onChange={(e) => setGrades(e.target.value)}
              spellCheck={false}
              autoComplete="off"
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}
