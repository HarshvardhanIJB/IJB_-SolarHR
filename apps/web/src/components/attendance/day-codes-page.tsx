'use client';

import {
  Banner,
  Button,
  Card,
  CardHeader,
  DatePicker,
  Field,
  Input,
  Page,
  PageHeader,
  Skeleton,
  toast,
} from '@solarhr/ui';
import {
  DAY_SITUATIONS,
  DEFAULT_DAY_CODES,
  LEAVE_TYPE_PREFIX,
  addDays,
  leaveSituation,
  validateDayCodes,
  type BaseSituation,
  type DayCode,
} from '@solarhr/module-attendance/client';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { formatDay, useAccess, useClock, useErrorText } from './hooks';
import { AttendanceSectionNav } from './section-nav';

type Draft = Record<string, { code: string; name: string }>;

/** The codes and names the company shows for days: screens, the muster and exports use them. */
export function DayCodesPage() {
  const t = useTranslations('attendance.codes');
  const locale = useLocale();
  const access = useAccess();
  const clock = useClock();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const sets = trpc.dayCodes.list.useQuery(undefined, { retry: false });
  const types = trpc.leave.types.list.useQuery({}, { retry: false });
  const [edits, setEdits] = useState<Draft>({});
  const [from, setFrom] = useState<string | null>(null);
  const save = trpc.dayCodes.save.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      setEdits({});
      void utils.dayCodes.list.invalidate();
      void utils.attendance.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });

  const latest = sets.data?.[0];
  const base: readonly DayCode[] = latest?.codes ?? DEFAULT_DAY_CODES;
  const current = (situation: string, fallbackName = '') => {
    const saved = base.find((c) => c.situation === situation);
    return edits[situation] ?? { code: saved?.code ?? '', name: saved?.name ?? fallbackName };
  };
  const set = (situation: string, value: { code: string; name: string }) =>
    setEdits((previous) => ({ ...previous, [situation]: value }));

  // Every leave type may have a code of its own; a saved one stays listed even if its type is gone.
  const typeRows = new Map<string, string>(
    (types.data ?? []).map((type) => [type.code, type.name]),
  );
  for (const c of base)
    if (c.situation.startsWith(LEAVE_TYPE_PREFIX)) {
      const typeCode = c.situation.slice(LEAVE_TYPE_PREFIX.length);
      if (!typeRows.has(typeCode)) typeRows.set(typeCode, c.name);
    }
  const codes: DayCode[] = [
    ...DAY_SITUATIONS.map((situation) => ({ situation, ...current(situation) })),
    ...[...typeRows].flatMap(([typeCode, name]) => {
      const situation = leaveSituation(typeCode);
      const value = current(situation, name);
      return value.code.trim() ? [{ situation, ...value }] : [];
    }),
  ];
  const problems = validateDayCodes(codes);
  // A version that has begun is followed by a later one; one still to come may be saved again.
  const begun = !!latest && !!clock.today && latest.effectiveFrom <= clock.today;
  const earliest = latest
    ? begun
      ? addDays(latest.effectiveFrom, 1)
      : latest.effectiveFrom
    : null;
  const effectiveFrom =
    from ?? (earliest && clock.today && earliest > clock.today ? earliest : clock.today);
  const canEdit = access.codeManage;

  const row = (situation: string, label: string, optional: boolean, fallbackName = '') => {
    const value = current(situation, fallbackName);
    const bad = problems.find((p) => p.situation === situation);
    return (
      <li
        key={situation}
        className="grid gap-3 py-3 sm:grid-cols-[minmax(0,1fr)_7rem_minmax(0,1fr)] sm:items-end"
        data-testid={`code-row-${situation}`}
      >
        <p className="text-callout font-medium">{label}</p>
        <Field label={t('code')} {...(bad ? { error: t(`problems.${bad.problem}`) } : {})}>
          <Input
            aria-label={t('codeFor', { situation: label })}
            value={value.code}
            maxLength={6}
            disabled={!canEdit}
            {...(optional ? { placeholder: t('asGeneral') } : {})}
            onChange={(e) => set(situation, { ...value, code: e.target.value })}
          />
        </Field>
        <Field label={t('name')}>
          <Input
            aria-label={t('nameFor', { situation: label })}
            value={value.name}
            maxLength={60}
            disabled={!canEdit}
            onChange={(e) => set(situation, { ...value, name: e.target.value })}
          />
        </Field>
      </li>
    );
  };

  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={<AttendanceSectionNav inHeader />}
      />
      {sets.isLoading && <Skeleton className="h-64" rounded="card" />}
      {sets.isError && <LoadError query={sets} title={errorText(sets.error)} />}
      {sets.data && (
        <div className="flex flex-col gap-6">
          {!latest && (
            <Banner tone="info" title={t('standardTitle')}>
              {t('standardText')}
            </Banner>
          )}
          <Card padding="md">
            <CardHeader title={t('situations')} />
            <ul className="divide-y divide-border">
              {DAY_SITUATIONS.map((situation: BaseSituation) =>
                row(situation, t(`situation.${situation}`), false),
              )}
            </ul>
          </Card>
          {typeRows.size > 0 && (
            <Card padding="md">
              <CardHeader title={t('leaveTypes')} />
              <p className="text-callout text-text-2">{t('leaveTypesText')}</p>
              <ul className="divide-y divide-border">
                {[...typeRows].map(([typeCode, name]) =>
                  row(leaveSituation(typeCode), name, true, name),
                )}
              </ul>
            </Card>
          )}
          {canEdit && (
            <div className="flex flex-wrap items-end gap-4">
              <Field label={t('from')}>
                <DatePicker
                  value={effectiveFrom}
                  onValueChange={setFrom}
                  {...(earliest ? { min: earliest } : {})}
                />
              </Field>
              <Button
                variant="primary"
                loading={save.isPending}
                disabled={problems.length > 0 || !effectiveFrom}
                onClick={() => effectiveFrom && save.mutate({ effectiveFrom, codes })}
                data-testid="save-codes"
              >
                {t('save')}
              </Button>
            </div>
          )}
          {sets.data.length > 0 && (
            <Card padding="md">
              <CardHeader title={t('history')} />
              <ul className="text-callout text-text-2" data-testid="code-versions">
                {sets.data.map((v) => (
                  <li key={v.id}>
                    {t('version', { n: v.version, date: formatDay(v.effectiveFrom, locale) })}
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
    </Page>
  );
}
