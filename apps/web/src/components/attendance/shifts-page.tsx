'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Checkbox,
  Chip,
  DatePicker,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  Sheet,
  SheetContent,
  Skeleton,
  Switch,
  toast,
} from '@solarhr/ui';
import { Plus, Trash2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { chosenDate } from '../../lib/chosen-date';
import { trpc } from '../../trpc/client';
import {
  formatDay,
  useAccess,
  useClock,
  useErrorText,
  type PatternView,
  type ShiftView,
} from './hooks';
import { LoadError } from '../load-error';
import { AttendanceSectionNav } from './section-nav';

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0] as const;

/** Shift definitions and weekly-off patterns. Changing one adds a version from a date; past days keep their times. */
export function ShiftsPage() {
  const t = useTranslations('attendance.shifts');
  const locale = useLocale();
  const access = useAccess();
  const errorText = useErrorText();
  const shifts = trpc.attendance.shifts.list.useQuery(undefined, { retry: false });
  const patterns = trpc.attendance.patterns.list.useQuery(undefined, { retry: false });
  const [shiftEdit, setShiftEdit] = useState<ShiftView | 'new' | null>(null);
  const [patternEdit, setPatternEdit] = useState<PatternView | 'new' | null>(null);

  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={<AttendanceSectionNav inHeader />}
      />
      {shifts.isError && <LoadError query={shifts} title={errorText(shifts.error)} />}

      <section aria-labelledby="shifts-h" className="mb-10">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 id="shifts-h" className="text-title-2">
            {t('shiftsTitle')}
          </h2>
          {access.rosterManage && (
            <Button leading={<Plus />} onClick={() => setShiftEdit('new')} data-testid="new-shift">
              {t('newShift')}
            </Button>
          )}
        </div>
        {shifts.isLoading && <Skeleton className="h-28 w-full" />}
        {shifts.data?.length === 0 && (
          <EmptyState
            illustration="calendar"
            title={t('noShifts')}
            description={t('noShiftsText')}
          />
        )}
        <div className="grid gap-4 md:grid-cols-2">
          {shifts.data?.map((shift) => {
            const current = shift.versions[0];
            return (
              <Card key={shift.id} as="article" aria-label={shift.name}>
                <CardHeader
                  title={`${shift.name} · ${shift.code}`}
                  subtitle={current ? `${current.startTime} – ${current.endTime}` : ''}
                  action={
                    access.rosterManage ? (
                      <Button size="sm" onClick={() => setShiftEdit(shift)}>
                        {t('edit')}
                      </Button>
                    ) : undefined
                  }
                />
                <div className="mt-3 flex flex-wrap gap-2">
                  {current?.crossesMidnight && <Badge tone="accent">{t('crossesMidnight')}</Badge>}
                  {!shift.active && <Badge tone="neutral">{t('retired')}</Badge>}
                  {current?.breaks.map((b, i) => (
                    <Badge key={i} tone="neutral" icon={false}>
                      {t(b.paid ? 'breakPaid' : 'breakUnpaid', { start: b.start, end: b.end })}
                    </Badge>
                  ))}
                </div>
                {shift.versions.length > 1 && (
                  <ul className="mt-3 space-y-1 text-callout text-text-2">
                    {shift.versions.map((v) => (
                      <li key={v.id}>
                        {t('version', {
                          from: formatDay(v.effectiveFrom, locale),
                          start: v.startTime,
                          end: v.endTime,
                        })}
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            );
          })}
        </div>
      </section>

      <section aria-labelledby="patterns-h">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 id="patterns-h" className="text-title-2">
            {t('patternsTitle')}
          </h2>
          {access.rosterManage && (
            <Button
              leading={<Plus />}
              onClick={() => setPatternEdit('new')}
              data-testid="new-pattern"
            >
              {t('newPattern')}
            </Button>
          )}
        </div>
        {patterns.isLoading && <Skeleton className="h-28 w-full" />}
        {patterns.isError && <LoadError query={patterns} title={errorText(patterns.error)} />}
        <div className="grid gap-4 md:grid-cols-2">
          {patterns.data?.map((pattern) => {
            const current = pattern.versions[0];
            return (
              <Card key={pattern.id} as="article" aria-label={pattern.name}>
                <CardHeader
                  title={`${pattern.name} · ${pattern.code}`}
                  subtitle={t('since', {
                    date: current ? formatDay(current.effectiveFrom, locale) : '',
                  })}
                  action={
                    access.rosterManage ? (
                      <Button size="sm" onClick={() => setPatternEdit(pattern)}>
                        {t('edit')}
                      </Button>
                    ) : undefined
                  }
                />
                <div className="mt-3 flex flex-wrap gap-2">
                  {current?.offDays.map((off) => (
                    <Badge key={off.weekday} tone="neutral" icon={false}>
                      {new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(
                        new Date(Date.UTC(2026, 0, 4 + off.weekday)),
                      )}
                      {off.weeks ? ` (${off.weeks.join(', ')})` : ''}
                    </Badge>
                  ))}
                </div>
              </Card>
            );
          })}
        </div>
      </section>

      {shiftEdit && (
        <ShiftSheet
          value={shiftEdit === 'new' ? null : shiftEdit}
          onClose={() => setShiftEdit(null)}
        />
      )}
      {patternEdit && (
        <PatternSheet
          value={patternEdit === 'new' ? null : patternEdit}
          onClose={() => setPatternEdit(null)}
        />
      )}
    </Page>
  );
}

function ShiftSheet({ value, onClose }: { value: ShiftView | null; onClose: () => void }) {
  const t = useTranslations('attendance.shifts');
  const errorText = useErrorText();
  const clock = useClock();
  const utils = trpc.useUtils();
  const save = trpc.attendance.shifts.save.useMutation();
  const current = value?.versions[0];
  const [code, setCode] = useState(value?.code ?? '');
  const [name, setName] = useState(value?.name ?? '');
  // Only what the person picked is state: until then it is the organisation's today, whenever the
  // clock answers (a copy taken at the first render would stay empty).
  const [picked, setFrom] = useState<string | null | undefined>(undefined);
  const from = chosenDate(picked, clock.today);
  const [start, setStart] = useState(current?.startTime ?? '09:00');
  const [end, setEnd] = useState(current?.endTime ?? '18:00');
  const [breaks, setBreaks] = useState(current?.breaks ?? []);
  const [failure, setFailure] = useState<string | null>(null);

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        title={value ? t('editShift', { name: value.name }) : t('newShift')}
        description={value ? t('versionNote') : undefined}
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={save.isPending}
              disabled={!from}
              onClick={async () => {
                setFailure(null);
                try {
                  await save.mutateAsync({
                    ...(value ? { id: value.id } : {}),
                    code,
                    name,
                    effectiveFrom: from!,
                    startTime: start,
                    endTime: end,
                    breaks,
                  });
                  await utils.attendance.shifts.invalidate();
                  toast({ tone: 'positive', title: t('saved') });
                  onClose();
                } catch (error) {
                  setFailure(errorText(error));
                }
              }}
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-5">
          {failure && <Banner tone="negative" title={failure} />}
          <Field label={t('code')} required>
            <Input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              disabled={value !== null}
              maxLength={32}
            />
          </Field>
          <Field label={t('name')} required>
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
          </Field>
          <Field label={t('effectiveFrom')} required hint={t('effectiveHint')}>
            <DatePicker
              value={from}
              onValueChange={setFrom}
              {...(clock.today ? { today: clock.today } : {})}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('start')} required>
              <Input type="time" value={start} onChange={(e) => setStart(e.target.value)} />
            </Field>
            <Field label={t('end')} required hint={end <= start ? t('endsNextDay') : undefined}>
              <Input type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
            </Field>
          </div>
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1 text-headline">{t('breaks')}</legend>
            {breaks.map((b, i) => (
              <div key={i} className="grid grid-cols-[1fr_1fr_auto_auto] items-end gap-2">
                <Field label={t('breakStart')}>
                  <Input
                    type="time"
                    value={b.start}
                    onChange={(e) =>
                      setBreaks(
                        breaks.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)),
                      )
                    }
                  />
                </Field>
                <Field label={t('breakEnd')}>
                  <Input
                    type="time"
                    value={b.end}
                    onChange={(e) =>
                      setBreaks(breaks.map((x, j) => (j === i ? { ...x, end: e.target.value } : x)))
                    }
                  />
                </Field>
                <Switch
                  label={t('paid')}
                  checked={b.paid}
                  onCheckedChange={(paid) =>
                    setBreaks(breaks.map((x, j) => (j === i ? { ...x, paid } : x)))
                  }
                />
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={t('removeBreak')}
                  onClick={() => setBreaks(breaks.filter((_, j) => j !== i))}
                >
                  <Trash2 />
                </Button>
              </div>
            ))}
            <Button
              type="button"
              size="sm"
              leading={<Plus />}
              onClick={() => setBreaks([...breaks, { start: '13:00', end: '14:00', paid: false }])}
            >
              {t('addBreak')}
            </Button>
          </fieldset>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function PatternSheet({ value, onClose }: { value: PatternView | null; onClose: () => void }) {
  const t = useTranslations('attendance.shifts');
  const locale = useLocale();
  const errorText = useErrorText();
  const clock = useClock();
  const utils = trpc.useUtils();
  const save = trpc.attendance.patterns.save.useMutation();
  const current = value?.versions[0];
  const [code, setCode] = useState(value?.code ?? '');
  const [name, setName] = useState(value?.name ?? '');
  // Only what the person picked is state: until then it is the organisation's today, whenever the
  // clock answers (a copy taken at the first render would stay empty).
  const [picked, setFrom] = useState<string | null | undefined>(undefined);
  const from = chosenDate(picked, clock.today);
  const [days, setDays] = useState<Record<number, number[] | null | undefined>>(
    Object.fromEntries((current?.offDays ?? []).map((o) => [o.weekday, o.weeks])),
  );
  const [failure, setFailure] = useState<string | null>(null);
  const weekday = (d: number) =>
    new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(
      new Date(Date.UTC(2026, 0, 4 + d)),
    );

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        title={value ? t('editPattern', { name: value.name }) : t('newPattern')}
        description={value ? t('versionNote') : undefined}
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={save.isPending}
              disabled={!from}
              onClick={async () => {
                setFailure(null);
                try {
                  await save.mutateAsync({
                    ...(value ? { id: value.id } : {}),
                    code,
                    name,
                    effectiveFrom: from!,
                    offDays: Object.entries(days)
                      .filter(([, weeks]) => weeks !== undefined)
                      .map(([d, weeks]) => ({ weekday: Number(d), weeks: weeks ?? null })),
                  });
                  await utils.attendance.patterns.invalidate();
                  toast({ tone: 'positive', title: t('saved') });
                  onClose();
                } catch (error) {
                  setFailure(errorText(error));
                }
              }}
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-5">
          {failure && <Banner tone="negative" title={failure} />}
          <Field label={t('code')} required>
            <Input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              disabled={value !== null}
              maxLength={32}
            />
          </Field>
          <Field label={t('name')} required>
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
          </Field>
          <Field label={t('effectiveFrom')} required hint={t('effectiveHint')}>
            <DatePicker
              value={from}
              onValueChange={setFrom}
              {...(clock.today ? { today: clock.today } : {})}
            />
          </Field>
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1 text-headline">{t('offDays')}</legend>
            {WEEKDAYS.map((d) => {
              const on = days[d] !== undefined;
              const weeks = days[d];
              return (
                <div key={d} className="flex flex-wrap items-center gap-2">
                  <Checkbox
                    label={weekday(d)}
                    checked={on}
                    onCheckedChange={(checked) =>
                      setDays({ ...days, [d]: checked ? null : undefined })
                    }
                  />
                  {on && (
                    <span className="flex flex-wrap items-center gap-1">
                      <Chip
                        selected={weeks === null}
                        onSelectedChange={() => setDays({ ...days, [d]: null })}
                      >
                        {t('everyWeek')}
                      </Chip>
                      {[1, 2, 3, 4, 5].map((w) => (
                        <Chip
                          key={w}
                          selected={weeks?.includes(w) ?? false}
                          onSelectedChange={(selected) => {
                            const set = new Set(weeks ?? []);
                            if (selected) set.add(w);
                            else set.delete(w);
                            setDays({ ...days, [d]: set.size === 0 ? null : [...set].sort() });
                          }}
                        >
                          {t('weekN', { n: w })}
                        </Chip>
                      ))}
                    </span>
                  )}
                </div>
              );
            })}
          </fieldset>
        </div>
      </SheetContent>
    </Sheet>
  );
}
