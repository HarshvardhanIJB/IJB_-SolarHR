'use client';

import {
  Banner,
  Button,
  Card,
  DatePicker,
  Field,
  Input,
  MoneyInput,
  PageSkeleton,
  SegmentedControl,
  Select,
  Stepper,
  Textarea,
  WizardPage,
  toast,
} from '@solarhr/ui';
import { ArrowLeft, ArrowRight, Check, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { MODES, TRAVEL_MODES, normCity } from '@solarhr/module-travel/client';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useDay, useErrorText, useMoney } from './hooks';

const STEPS = ['trip', 'route', 'review'] as const;

interface LegDraft {
  fromCity: string;
  toCity: string;
  departOn: string;
  mode: string;
  travelClass: string;
  isReturn: boolean;
  fare: bigint | null;
  hotel: bigint | null;
}

const blankLeg = (from: string, date: string, isReturn = false): LegDraft => ({
  fromCity: from,
  toCity: '',
  departOn: date,
  mode: 'train',
  travelClass: '',
  isReturn,
  fare: null,
  hotel: null,
});

/** Calls with the value of `value` that held still for `ms`: the live summary does not ask on every keystroke. */
function useSettled<T>(value: T, ms = 350): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * The trip request (a Wizard): what the trip is for, then the route with the entitlement of the grade
 * shown beside each choice, then the advance and a review. A choice above the entitlement is allowed
 * with a reason and goes to one more approver. A draft is saved when the request is made, so the same
 * flow edits a draft or a trip sent back.
 */
export function TripWizard({ tripId: existing }: { tripId?: string | undefined }) {
  const t = useTranslations('travel.wizard');
  const sayIssue = t as unknown as (key: string, values: Record<string, number>) => string;
  const modeWords = useTranslations('travel.modes');
  const classWords = useTranslations('travel.classes');
  const flagWords = useTranslations('travel.flags');
  const sayFlag = flagWords as unknown as (
    key: string,
    values: Record<string, string | number>,
  ) => string;
  const router = useRouter();
  const errorText = useErrorText();
  const money = useMoney();
  const day = useDay();
  const utils = trpc.useUtils();
  const [step, setStep] = useState(0);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [purpose, setPurpose] = useState('');
  const [visitKind, setVisitKind] = useState<'site' | 'client' | 'other'>('site');
  const [legs, setLegs] = useState<LegDraft[]>([]);
  const [advance, setAdvance] = useState<bigint | null>(null);
  const [reason, setReason] = useState('');
  const [loaded, setLoaded] = useState(!existing);

  const todayQuery = trpc.travel.trips.today.useQuery(undefined, { retry: false });
  const today = todayQuery.data?.today ?? '';
  const trip = trpc.travel.trips.get.useQuery(
    { id: existing! },
    { enabled: Boolean(existing), retry: false, refetchOnWindowFocus: false },
  );

  // A trip being edited fills the form once.
  useEffect(() => {
    if (!existing || loaded || !trip.data) return;
    const d = trip.data;
    setPurpose(d.trip.purpose);
    setVisitKind(d.trip.visitKind as 'site' | 'client' | 'other');
    setAdvance(BigInt(d.trip.advanceRequestedPaise));
    setReason(d.trip.exceptionReason ?? '');
    setLegs(
      d.legs.map((l) => ({
        fromCity: l.fromCity,
        toCity: l.toCity,
        departOn: l.departOn,
        mode: l.mode,
        travelClass: l.travelClass,
        isReturn: l.isReturn,
        fare: BigInt(l.fareEstimatePaise),
        hotel: BigInt(l.hotelPerNightPaise) > 0n ? BigInt(l.hotelPerNightPaise) : null,
      })),
    );
    setStep(1);
    setLoaded(true);
  }, [existing, loaded, trip.data]);

  const firstDate = legs
    .map((l) => l.departOn)
    .filter(Boolean)
    .sort()[0];
  const entitlement = trpc.travel.trips.entitlement.useQuery(
    firstDate ? { date: firstDate } : undefined,
    { retry: false, staleTime: 60_000 },
  );
  const ent = entitlement.data;

  const complete = (l: LegDraft) =>
    l.fromCity.trim().length >= 2 &&
    l.toCity.trim().length >= 2 &&
    l.departOn !== '' &&
    l.travelClass !== '';
  const allComplete = legs.length > 0 && legs.every(complete);
  const input = useMemo(
    () => ({
      purpose: purpose.trim().length >= 3 ? purpose.trim() : 'Trip',
      visitKind,
      legs: legs.map((l) => ({
        fromCity: l.fromCity,
        toCity: l.toCity,
        departOn: l.departOn,
        mode: l.mode as (typeof MODES)[number],
        travelClass: l.travelClass,
        isReturn: l.isReturn,
        fareEstimatePaise: (l.fare ?? 0n).toString(),
        hotelPerNightPaise: l.isReturn ? '0' : (l.hotel ?? 0n).toString(),
      })),
      advanceRequestedPaise: (advance ?? 0n).toString(),
    }),
    [purpose, visitKind, legs, advance],
  );
  const settledInput = useSettled(input);
  const preview = trpc.travel.trips.preview.useQuery(settledInput, {
    enabled: allComplete,
    retry: false,
    placeholderData: (previous) => previous,
  });
  const p = allComplete ? preview.data : undefined;

  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const save = trpc.travel.trips.save.useMutation({ onError: fail });
  const submit = trpc.travel.trips.submit.useMutation({ onError: fail });

  const go = (to: number) => {
    setDirection(to > step ? 1 : -1);
    setStep(to);
  };
  // A leg leaves no earlier than the one before it, and no leg before today.
  const earliest = (index: number) => {
    const before = legs[index - 1]?.departOn;
    return before && before > today ? before : today;
  };
  const setLeg = (index: number, change: Partial<LegDraft>) =>
    setLegs((list) => list.map((l, i) => (i === index ? { ...l, ...change } : l)));
  const addLeg = (isReturn: boolean) =>
    setLegs((list) => {
      const last = list[list.length - 1];
      const start = isReturn ? (list[0]?.fromCity ?? '') : (last?.toCity ?? '');
      const leg = blankLeg(start, last?.departOn ?? today, isReturn);
      if (isReturn && last) leg.fromCity = last.toCity;
      if (isReturn && list[0]) leg.toCity = list[0].fromCity;
      return [...list, leg];
    });

  if (existing && !loaded) {
    if (trip.isLoadingError) {
      return (
        <div className="p-6">
          <LoadError query={trip} title={errorText(trip.error)} />
        </div>
      );
    }
    return <PageSkeleton kind="record" label={t('loading')} />;
  }
  if (trip.data && !trip.data.can.edit) {
    return (
      <div className="p-6">
        <Banner tone="info" title={t('notEditable')} />
      </div>
    );
  }

  // What the screen could not read is said, with a way to ask again.
  const failed = [todayQuery, entitlement, preview].find((q) => q.isError);
  const loadNotice = failed ? (
    <div className="mb-4">
      <LoadError query={failed} title={errorText(failed.error)} />
    </div>
  ) : null;

  const flags = p?.flags ?? [];
  const needsReason = flags.length > 0;
  const reasonOk = !needsReason || reason.trim().length >= 10;
  const routeOk = allComplete && (p?.issues.length ?? 1) === 0 && legs.some((l) => l.isReturn);
  const advanceOk = !p || (advance ?? 0n) <= BigInt(p.advanceLimitPaise);
  const detailsReady = purpose.trim().length >= 3;
  // What keeps the step's main button off, said in words under the step.
  const why =
    step === 0
      ? detailsReady
        ? null
        : t('need.purpose')
      : step === 1
        ? !allComplete
          ? t('need.legs')
          : !legs.some((l) => l.isReturn)
            ? t('need.returnLeg')
            : (p?.issues.length ?? 0) > 0
              ? t('need.issues')
              : null
        : !detailsReady || !allComplete || !legs.some((l) => l.isReturn)
          ? t('need.back')
          : !reasonOk
            ? t('need.reason')
            : !advanceOk
              ? t('need.advance')
              : null;
  const describedBy = why ? 'why-blocked' : undefined;

  const classOptions = (mode: string) =>
    (TRAVEL_MODES[mode as keyof typeof TRAVEL_MODES] ?? []).map((cls) => {
      const allowed =
        ent?.modes.find((m) => m.mode === mode)?.classes.find((c) => c.travelClass === cls)
          ?.allowed ?? true;
      return {
        value: cls,
        label: `${classWords(cls as never)} · ${allowed ? t('within') : t('above')}`,
      };
    });

  const finish = async () => {
    try {
      const saved = await save.mutateAsync({
        ...(existing ? { id: existing } : {}),
        trip: { ...input, purpose: purpose.trim(), exceptionReason: needsReason ? reason : null },
      });
      const done = await submit.mutateAsync({ id: saved.id });
      toast({ title: t('submitted'), tone: 'positive' });
      void utils.travel.trips.mine.invalidate();
      router.push(`/staff/me/trips/${done.id}`);
    } catch {
      // The mutation's own handler already said what went wrong.
    }
  };
  const saveDraft = async () => {
    try {
      const saved = await save.mutateAsync({
        ...(existing ? { id: existing } : {}),
        trip: { ...input, purpose: purpose.trim(), exceptionReason: needsReason ? reason : null },
      });
      toast({ title: t('draftSaved'), tone: 'positive' });
      void utils.travel.trips.mine.invalidate();
      router.push(`/staff/me/trips/${saved.id}`);
    } catch {
      // The mutation's own handler already said what went wrong.
    }
  };

  return (
    <WizardPage
      header={{ title: existing ? t('titleEdit') : t('title'), subtitle: t('subtitle') }}
      stepper={
        <Stepper
          label={t('stepperLabel')}
          steps={STEPS.map((id) => ({ id, label: t(`step.${id}` as never) }))}
          current={step}
          onStepClick={(i) => {
            if (i < step) go(i);
          }}
        />
      }
      stepKey={STEPS[step]!}
      direction={direction}
      summary={
        <Card padding="md" data-testid="trip-summary">
          <h2 className="text-headline">{t('summary')}</h2>
          {ent && (
            <p className="mt-1 text-caption text-text-2" data-testid="grade-note">
              {ent.gradeCode ? t('yourGrade', { grade: ent.gradeCode }) : t('noGrade')}
            </p>
          )}
          <dl className="mt-3 flex flex-col gap-2 text-callout">
            <div className="flex justify-between gap-3">
              <dt className="text-text-2">{t('summaryFares')}</dt>
              <dd className="num">{money(p?.faresPaise ?? '0')}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-text-2">{t('summaryHotel')}</dt>
              <dd className="num">{money(p?.hotelPaise ?? '0')}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-text-2">{t('summaryAllowance')}</dt>
              <dd className="num" data-testid="summary-allowance">
                {money(p?.allowancePaise ?? '0')}
              </dd>
            </div>
            <div className="flex justify-between gap-3 border-t border-border pt-2">
              <dt className="text-headline">{t('summaryEstimate')}</dt>
              <dd className="num text-headline" data-testid="summary-estimate">
                {money(p?.estimatePaise ?? '0')}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-text-2">
                {t('summaryAdvanceLimit', { percent: p?.advanceMaxPercent ?? 0 })}
              </dt>
              <dd className="num" data-testid="summary-advance-limit">
                {money(p?.advanceLimitPaise ?? '0')}
              </dd>
            </div>
          </dl>
          {flags.length > 0 && (
            <div className="mt-3" data-testid="summary-flags">
              <p className="text-callout text-warning">
                {t('summaryAbove', { count: flags.length })}
              </p>
              <ul className="mt-1 list-disc pl-5 text-caption text-text-2">
                {flags.map((f, i) => (
                  <li key={`${f.code}-${f.legNo ?? 0}-${i}`}>
                    {sayFlag(f.code, {
                      leg: f.legNo ?? 0,
                      over: money(f.overPaise ?? '0'),
                    })}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      }
      footer={
        <>
          <Button
            variant="ghost"
            leading={<ArrowLeft />}
            disabled={step === 0}
            onClick={() => go(step - 1)}
          >
            {t('back')}
          </Button>
          <span className="flex flex-wrap justify-end gap-2">
            {step === 2 && (
              <Button
                loading={save.isPending && !submit.isPending}
                disabled={!routeOk || !detailsReady}
                onClick={() => void saveDraft()}
              >
                {t('saveDraft')}
              </Button>
            )}
            {step === 0 && (
              <Button
                variant="primary"
                trailing={<ArrowRight />}
                // The route step's date pickers start from today, so it waits for the date.
                disabled={!detailsReady || !today}
                aria-describedby={describedBy}
                onClick={() => {
                  if (legs.length === 0) {
                    setLegs([blankLeg('', today)]);
                  }
                  go(1);
                }}
              >
                {t('continue')}
              </Button>
            )}
            {step === 1 && (
              <Button
                variant="primary"
                trailing={<ArrowRight />}
                disabled={!routeOk}
                aria-describedby={describedBy}
                onClick={() => go(2)}
                data-testid="to-review"
              >
                {t('review')}
              </Button>
            )}
            {step === 2 && (
              <Button
                variant="primary"
                leading={<Check />}
                disabled={!routeOk || !detailsReady || !reasonOk || !advanceOk}
                aria-describedby={describedBy}
                loading={submit.isPending}
                onClick={() => void finish()}
                data-testid="submit-trip"
              >
                {t('submit')}
              </Button>
            )}
          </span>
        </>
      }
    >
      {loadNotice}
      {step === 0 && (
        <div className="flex flex-col gap-5" data-testid="wizard-trip">
          <Field label={t('purpose')} required hint={t('purposeHint')}>
            <Input
              value={purpose}
              maxLength={200}
              onChange={(e) => setPurpose(e.target.value)}
              data-testid="trip-purpose"
            />
          </Field>
          <Field label={t('visitKind')}>
            <SegmentedControl
              aria-label={t('visitKind')}
              value={visitKind}
              onValueChange={setVisitKind}
              options={[
                { value: 'site', label: t('kindSite') },
                { value: 'client', label: t('kindClient') },
                { value: 'other', label: t('kindOther') },
              ]}
            />
          </Field>
        </div>
      )}

      {step === 1 && (
        <div className="flex flex-col gap-4" data-testid="wizard-route">
          <p className="text-callout text-text-2">{t('routeHelp')}</p>
          {ent && ent.cityClasses.length > 0 && (
            <p className="text-caption text-text-2" data-testid="entitlement-note">
              {ent.cityClasses
                .map((c) =>
                  t('capNote', {
                    class: c.cityClass,
                    hotel: money(c.hotelCapPaise),
                    allowance: money(c.allowancePaise),
                  }),
                )
                .join(' · ')}
            </p>
          )}
          <ul className="flex flex-col gap-3" aria-label={t('legsList')}>
            {legs.map((leg, i) => {
              const result = p?.legs.find((x) => x.legNo === i + 1);
              const known = ent?.cities.find((c) => c.city === normCity(leg.toCity));
              const cls = result?.cityClass ?? known?.cityClass;
              const hotelOver = result && BigInt(result.hotelOverPaise) > 0n;
              return (
                <li key={i}>
                  <Card padding="md" data-testid="leg-card" data-leg={i + 1}>
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <p className="text-headline">
                        {leg.isReturn ? t('legReturn', { n: i + 1 }) : t('leg', { n: i + 1 })}
                      </p>
                      {legs.length > 1 && (
                        <Button
                          size="sm"
                          variant="ghost"
                          leading={<Trash2 />}
                          onClick={() => setLegs((list) => list.filter((_, j) => j !== i))}
                        >
                          {t('removeLeg')}
                        </Button>
                      )}
                    </div>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field label={t('from')} required>
                        <Input
                          value={leg.fromCity}
                          maxLength={60}
                          onChange={(e) => setLeg(i, { fromCity: e.target.value })}
                          data-testid="leg-from"
                        />
                      </Field>
                      <Field
                        label={t('to')}
                        required
                        hint={cls ? t('cityClass', { class: cls }) : undefined}
                      >
                        <Input
                          value={leg.toCity}
                          maxLength={60}
                          onChange={(e) => setLeg(i, { toCity: e.target.value })}
                          data-testid="leg-to"
                        />
                      </Field>
                      <Field label={t('departOn')} required>
                        <DatePicker
                          value={leg.departOn || null}
                          min={earliest(i)}
                          // While an edited trip opens before the date has arrived, the app's own applies.
                          {...(today ? { today } : {})}
                          clearable={false}
                          onValueChange={(d) => d && setLeg(i, { departOn: d })}
                        />
                      </Field>
                      <Field label={t('mode')} required>
                        <Select
                          aria-label={t('mode')}
                          options={MODES.map((m) => ({ value: m, label: modeWords(m as never) }))}
                          value={leg.mode}
                          onValueChange={(v) => setLeg(i, { mode: v, travelClass: '' })}
                        />
                      </Field>
                      <Field
                        label={t('travelClass')}
                        required
                        {...(result
                          ? {
                              hint: result.entitled ? t('classWithin') : t('classAbove'),
                            }
                          : {})}
                      >
                        <Select
                          aria-label={t('travelClass')}
                          placeholder={t('classPlaceholder')}
                          options={classOptions(leg.mode)}
                          {...(leg.travelClass ? { value: leg.travelClass } : {})}
                          onValueChange={(v) => setLeg(i, { travelClass: v })}
                        />
                      </Field>
                      <Field label={t('fare')} required>
                        <MoneyInput
                          aria-label={t('fare')}
                          value={leg.fare}
                          onValueChange={(v) => setLeg(i, { fare: v })}
                        />
                      </Field>
                      {!leg.isReturn && (
                        <Field
                          label={t('hotel')}
                          optionalLabel={t('optional')}
                          hint={
                            result
                              ? hotelOver
                                ? t('hotelAbove', { cap: money(result.hotelCapPaise) })
                                : t('hotelCap', { cap: money(result.hotelCapPaise) })
                              : undefined
                          }
                        >
                          <MoneyInput
                            aria-label={t('hotel')}
                            value={leg.hotel}
                            invalid={Boolean(hotelOver)}
                            onValueChange={(v) => setLeg(i, { hotel: v })}
                          />
                        </Field>
                      )}
                    </div>
                    {result && !leg.isReturn && result.days > 0 && (
                      <p className="mt-3 text-caption text-text-2" data-testid="leg-days">
                        {t('legDays', {
                          nights: result.nights,
                          days: result.days,
                          rate: money(result.allowanceRatePaise),
                          amount: money(result.allowancePaise),
                        })}
                      </p>
                    )}
                  </Card>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap gap-2">
            <Button leading={<Plus />} onClick={() => addLeg(false)} data-testid="add-leg">
              {t('addLeg')}
            </Button>
            {!legs.some((l) => l.isReturn) && legs.length > 0 && (
              <Button leading={<Plus />} onClick={() => addLeg(true)} data-testid="add-return">
                {t('addReturn')}
              </Button>
            )}
          </div>
          {p && p.issues.length > 0 && (
            <Banner tone="warning" title={t('routeIssuesTitle')}>
              <ul className="list-disc pl-5">
                {p.issues.map((issue, i) => (
                  <li key={`${issue.code}-${i}`}>
                    {sayIssue(`issue.${issue.code}`, { leg: issue.legNo ?? 0 })}
                  </li>
                ))}
              </ul>
            </Banner>
          )}
        </div>
      )}

      {step === 2 && (
        <div className="flex flex-col gap-4" data-testid="wizard-review">
          <p className="text-callout text-text-2">{purpose}</p>
          <ul className="flex flex-col gap-2">
            {legs.map((leg, i) => (
              <li
                key={i}
                className="rounded-card border border-border p-3 text-callout"
                data-testid="review-leg"
              >
                {leg.fromCity} → {leg.toCity} · {day(leg.departOn)} · {modeWords(leg.mode as never)}{' '}
                {classWords(leg.travelClass as never)}
              </li>
            ))}
          </ul>
          {p?.stale && (
            <div data-testid="stale-warning">
              <Banner tone="warning" title={t('staleTitle')}>
                {t('staleText', { serial: p.stale.serial ?? '', date: day(p.stale.paidOn) })}
              </Banner>
            </div>
          )}
          <Field
            label={t('advance')}
            optionalLabel={t('optional')}
            hint={t('advanceHint', {
              limit: money(p?.advanceLimitPaise ?? '0'),
              percent: p?.advanceMaxPercent ?? 0,
            })}
            error={advanceOk ? undefined : t('advanceTooHigh')}
          >
            <MoneyInput
              aria-label={t('advance')}
              value={advance}
              invalid={!advanceOk}
              onValueChange={setAdvance}
            />
          </Field>
          {needsReason && (
            <>
              <Banner tone="warning" title={t('exceptionTitle', { count: flags.length })}>
                {t('exceptionText')}
              </Banner>
              <Field label={t('reason')} required hint={t('reasonHint')}>
                <Textarea
                  value={reason}
                  rows={3}
                  maxLength={400}
                  onChange={(e) => setReason(e.target.value)}
                  data-testid="exception-reason"
                />
              </Field>
            </>
          )}
        </div>
      )}
      {why && (
        <p id="why-blocked" className="mt-4 text-callout text-text-2" data-testid="why-blocked">
          {why}
        </p>
      )}
    </WizardPage>
  );
}
