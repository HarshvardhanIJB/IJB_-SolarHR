'use client';

import {
  ApprovalTrail,
  Badge,
  Banner,
  Button,
  Card,
  DatePicker,
  DescriptionList,
  Field,
  Input,
  PageSkeleton,
  RecordPage,
  TabPanel,
  Textarea,
  Timeline,
  toast,
  type TimelineItem,
} from '@solarhr/ui';
import { Check, Pencil, Undo2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { BehalfCard } from './behalf-card';
import { useDay, useErrorText, useMoney } from './hooks';
import type { TripDetail } from './hooks';
import { PaymentForm } from './payment-form';
import { SettlementPanel } from './settlement-panel';
import { OwnTrips, TripStatusBadge } from './status';

const AMOUNT_KEYS = [
  'amount',
  'estimate',
  'advance',
  'bills',
  'allowance',
  'actuals',
  'balance',
] as const;

/**
 * One trip, as the traveller reads it and as staff in scope read it: the route with the entitlement
 * beside each choice, the advance, the settlement, the trail of every step and, for someone the
 * approval is waiting for, the decision. `base` is where this person's list lives.
 */
export function TripRecord({ tripId, base }: { tripId: string; base: 'me' | 'staff' }) {
  const t = useTranslations('travel.record');
  const say = t as unknown as (key: string, values?: Record<string, string | number>) => string;
  const modeWords = useTranslations('travel.modes');
  const classWords = useTranslations('travel.classes');
  const flagWords = useTranslations('travel.flags');
  const sayFlag = flagWords as unknown as (
    key: string,
    values: Record<string, string | number>,
  ) => string;
  const behalf = useTranslations('travel.behalf');
  const step = useTranslations('travel.step');
  const errorText = useErrorText();
  const money = useMoney();
  const day = useDay();
  const utils = trpc.useUtils();
  const trip = trpc.travel.trips.get.useQuery(
    { id: tripId },
    { retry: false, refetchOnWindowFocus: false },
  );
  const [comment, setComment] = useState('');
  const [reason, setReason] = useState('');
  const [startOn, setStartOn] = useState<string | null>(null);
  const [returnOn, setReturnOn] = useState<string | null>(null);
  const [otherDates, setOtherDates] = useState('');

  const refresh = () => {
    void utils.travel.trips.get.invalidate({ id: tripId });
    void utils.travel.trips.mine.invalidate();
    void utils.approvals.inbox.counts.invalidate();
  };
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const cancel = trpc.travel.trips.cancel.useMutation({
    onSuccess: () => {
      setReason('');
      toast({ title: t('cancelled'), tone: 'positive' });
      refresh();
    },
    onError: fail,
  });
  const travelled = trpc.travel.trips.travelled.useMutation({
    onSuccess: () => {
      toast({ title: t('travelledSaved'), tone: 'positive' });
      refresh();
    },
    onError: fail,
  });
  const advance = trpc.travel.advance.record.useMutation({
    onSuccess: () => {
      toast({ title: t('advanceSaved'), tone: 'positive' });
      refresh();
    },
    onError: fail,
  });
  const approve = trpc.approvals.request.approve.useMutation({
    onSuccess: () => {
      setComment('');
      toast({ title: t('approvedToast'), tone: 'positive' });
      refresh();
    },
    onError: fail,
  });
  const sendBack = trpc.approvals.request.sendBack.useMutation({
    onSuccess: () => {
      setComment('');
      refresh();
    },
    onError: fail,
  });
  const reject = trpc.approvals.request.reject.useMutation({
    onSuccess: () => {
      setComment('');
      refresh();
    },
    onError: fail,
  });
  useEffect(() => {
    if (trip.data && startOn === null) {
      // The planned first day, unless that is still ahead (the days travelled are never in the future).
      const planned = trip.data.trip.startsOn ?? trip.data.today;
      setStartOn(planned <= trip.data.today ? planned : trip.data.today);
      setReturnOn(trip.data.today);
    }
  }, [trip.data, startOn]);

  if (trip.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  if (trip.isLoadingError || !trip.data) {
    return (
      <div className="p-6">
        <LoadError query={trip} title={errorText(trip.error)} />
      </div>
    );
  }
  const data = trip.data;
  const c = data.trip;
  const can = data.can;
  const listHref = base === 'me' ? '/staff/me/trips' : '/staff/travel';
  // The request waiting for this person: the trip's own, or the one about its actuals.
  const toDecide = data.approval?.canDecide
    ? data.approval
    : data.actualsApproval?.canDecide
      ? data.actualsApproval
      : null;
  const deciding = toDecide !== null;
  const lastNote = (action: string) =>
    data.events.filter((e) => e.action === action).at(-1)?.note ?? null;
  const showSettlement = data.settlement !== null;

  const detailParams = (detail: TripDetail['events'][number]['detail']) => {
    const out: Record<string, string | number> = {};
    for (const [key, value] of Object.entries(detail)) {
      if (value === null) continue;
      out[key] = (AMOUNT_KEYS as readonly string[]).includes(key)
        ? money(String(value))
        : typeof value === 'boolean'
          ? String(value)
          : value;
    }
    for (const key of ['startOn', 'returnOn', 'paidOn']) {
      const v = detail[key];
      if (typeof v === 'string') out[key] = day(v);
    }
    if (typeof detail.route === 'string')
      out.route = t(detail.route === 'salary' ? 'routeSalary' : 'routeRepayment');
    return out;
  };

  const events: TimelineItem[] = [...data.events].reverse().map((e) => ({
    id: e.id,
    title: say(`trail.${e.action}`, detailParams(e.detail)),
    time: `${day(e.on)}, ${e.time}`,
    dateTime: e.at,
    ...(e.actorName ? { actor: e.actorName } : {}),
    ...(e.note ? { body: e.note } : {}),
    tone:
      e.action === 'rejected'
        ? ('negative' as const)
        : ['approved', 'advance_paid', 'settled'].includes(e.action)
          ? ('positive' as const)
          : ('neutral' as const),
  }));

  const dl = [
    { label: t('traveller'), value: c.personName + (c.employeeCode ? ` (${c.employeeCode})` : '') },
    ...(c.departmentName ? [{ label: t('department'), value: c.departmentName }] : []),
    ...(c.gradeCode ? [{ label: t('grade'), value: c.gradeCode }] : []),
    { label: t('dates'), value: `${day(c.startsOn)} – ${day(c.endsOn)}` },
    {
      label: t('estimate'),
      value: (
        <span className="num" data-testid="estimate">
          {money(c.estimatePaise)}
        </span>
      ),
    },
    {
      label: t('advanceAsked'),
      value: (
        <span className="num" data-testid="advance-asked">
          {BigInt(c.advanceRequestedPaise) > 0n ? money(c.advanceRequestedPaise) : t('noAdvance')}
        </span>
      ),
    },
    ...(c.advancePaidPaise
      ? [
          {
            label: t('advancePaid'),
            value: (
              <span className="num" data-testid="advance-paid">
                {money(c.advancePaidPaise)} · {day(c.advancePaidOn)}
              </span>
            ),
          },
        ]
      : []),
    ...(c.actualStartOn && c.actualReturnOn
      ? [{ label: t('travelledOn'), value: `${day(c.actualStartOn)} – ${day(c.actualReturnOn)}` }]
      : []),
    ...(c.settledOn ? [{ label: t('settledOn'), value: day(c.settledOn) }] : []),
  ];

  const stepsOf = (approval: TripDetail['approval']) =>
    (approval?.steps ?? []).map((s, i) => ({
      id: String(i),
      approver: s.approvers.join(', ') || t('approverTbd'),
      role: s.name,
      state:
        s.status === 'approved'
          ? ('approved' as const)
          : s.status === 'rejected'
            ? ('rejected' as const)
            : s.status === 'active'
              ? ('pending' as const)
              : ('waiting' as const),
      stateLabel: t(`stepState.${s.status}` as never),
    }));

  const legCards = data.legs.map((leg) => (
    <Card key={leg.legNo} padding="md" data-testid="record-leg" data-leg={leg.legNo}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-headline">
            {leg.legNo}. {leg.fromCity} → {leg.toCity}
          </p>
          <p className="text-callout text-text-2">
            {day(leg.departOn)} · {modeWords(leg.mode as never)}{' '}
            {classWords(leg.travelClass as never)}
            {leg.isReturn ? ` · ${t('wayBack')}` : ''}
          </p>
          {!leg.isReturn && (
            <p className="text-caption text-text-2">
              {t('stayLine', {
                class: leg.cityClass,
                nights: leg.nights,
                days: leg.days,
                rate: money(leg.allowanceRatePaise),
                amount: money(leg.allowancePaise),
              })}
            </p>
          )}
        </div>
        <p className="num shrink-0 text-headline">{money(leg.fareEstimatePaise)}</p>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Badge tone={leg.entitled ? 'positive' : 'warning'} icon={false}>
          <span data-testid="leg-entitled" data-entitled={leg.entitled}>
            {leg.entitled ? t('within') : t('above')}
          </span>
        </Badge>
        {BigInt(leg.hotelPerNightPaise) > 0n && (
          <Badge tone={BigInt(leg.hotelOverPaise) > 0n ? 'warning' : 'neutral'} icon={false}>
            {t('hotelLine', {
              rate: money(leg.hotelPerNightPaise),
              cap: money(leg.hotelCapPaise),
            })}
          </Badge>
        )}
      </div>
    </Card>
  ));

  // A person's own trip is read on a phone; staff read the same record in the operational scale.
  return (
    <RecordPage
      register={base === 'me' ? 'personal' : undefined}
      header={{
        title: c.serial ?? t('draftTitle'),
        subtitle: c.purpose,
        back: { href: listHref, label: t('back') },
        meta: (
          <OwnTrips.Provider value={base === 'me'}>
            <TripStatusBadge status={c.status} settlementOpen={c.settlementOpen} />
          </OwnTrips.Provider>
        ),
        actions: can.edit ? (
          <Button asChild variant="primary" leading={<Pencil />}>
            <Link href={`/staff/me/trips/${c.id}/edit`} data-testid="edit-trip">
              {c.status === 'sent_back' ? t('correct') : t('continueEditing')}
            </Link>
          </Button>
        ) : undefined,
      }}
      notice={trip.isError ? <LoadError query={trip} title={errorText(trip.error)} /> : undefined}
      defaultTab={showSettlement ? 'settlement' : 'route'}
      tabs={[
        { value: 'route', label: t('tabRoute'), count: data.legs.length },
        { value: 'money', label: t('tabMoney') },
        ...(showSettlement ? [{ value: 'settlement', label: t('tabSettlement') }] : []),
      ]}
      aside={
        <>
          {data.approval && (
            <Card padding="md">
              <h2 className="mb-3 text-headline">{t('approval')}</h2>
              <ApprovalTrail steps={stepsOf(data.approval)} label={t('approval')} />
            </Card>
          )}
          {data.actualsApproval && (
            <Card padding="md">
              <h2 className="mb-3 text-headline">{t('actualsApproval')}</h2>
              <ApprovalTrail steps={stepsOf(data.actualsApproval)} label={t('actualsApproval')} />
            </Card>
          )}
          <Card padding="md" data-testid="trip-trail">
            <h2 className="mb-3 text-headline">{t('trail.title')}</h2>
            <Timeline items={events} />
          </Card>
          {deciding && <div className="h-24 md:hidden" aria-hidden="true" />}
        </>
      }
      decisionBar={
        deciding ? (
          <div className="flex w-full flex-wrap items-center gap-2">
            <Input
              aria-label={t('comment')}
              placeholder={t('commentPlaceholder')}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              boxClassName="min-w-0 basis-full sm:flex-1 sm:basis-0"
            />
            <Button
              variant="primary"
              leading={<Check />}
              loading={approve.isPending}
              onClick={() =>
                toDecide && approve.mutate({ id: toDecide.id, ...(comment ? { comment } : {}) })
              }
              data-testid="approve-trip"
            >
              {t('approve')}
            </Button>
            <Button
              leading={<Undo2 />}
              disabled={comment.trim().length < 3}
              loading={sendBack.isPending}
              onClick={() => toDecide && sendBack.mutate({ id: toDecide.id, comment })}
            >
              {t('sendBack')}
            </Button>
            <Button
              variant="destructive-quiet"
              leading={<X />}
              disabled={comment.trim().length < 3}
              loading={reject.isPending}
              onClick={() => toDecide && reject.mutate({ id: toDecide.id, comment })}
            >
              {t('reject')}
            </Button>
          </div>
        ) : undefined
      }
    >
      <TabPanel value="route">
        <div className="flex flex-col gap-4">
          {c.nextStep && (
            <p className="text-callout text-text-2" data-testid="next-step">
              {t('waitingFor', { who: step(c.nextStep as never) })}
            </p>
          )}
          {c.status === 'sent_back' && (
            <Banner tone="warning" title={t('sentBackTitle')}>
              {lastNote('sent_back') ?? ''}
            </Banner>
          )}
          {c.status === 'rejected' && (
            <Banner tone="negative" title={t('rejectedTitle')}>
              {lastNote('rejected') ?? ''}
            </Banner>
          )}
          {c.hasException && (
            <Banner tone="info" title={t('exceptionTitle', { count: c.flags.length })}>
              <p data-testid="exception-reason-text">{c.exceptionReason}</p>
              <ul className="mt-1 list-disc pl-5">
                {c.flags.map((f, i) => (
                  <li key={`${f.code}-${f.legNo ?? 0}-${i}`}>
                    {sayFlag(f.code, {
                      leg: f.legNo ?? 0,
                      over: money(f.overPaise ?? '0'),
                    })}
                  </li>
                ))}
              </ul>
            </Banner>
          )}
          {legCards}
          <Card padding="md">
            <DescriptionList items={dl} columns={2} />
          </Card>
        </div>
      </TabPanel>
      <TabPanel value="money">
        <div className="flex flex-col gap-4">
          <Card padding="md" data-testid="advance-card">
            <h2 className="text-headline">{t('advanceTitle')}</h2>
            <p className="mt-1 text-callout text-text-2">
              {c.advancePaidPaise
                ? t('advancePaidText', {
                    amount: money(c.advancePaidPaise),
                    date: day(c.advancePaidOn),
                  })
                : BigInt(c.advanceRequestedPaise) > 0n
                  ? t('advanceAskedText', {
                      amount: money(c.advanceRequestedPaise),
                      limit: money(data.estimate.advanceLimitPaise),
                    })
                  : t('noAdvanceText')}
            </p>
            {can.recordAdvance && (
              <div className="mt-3">
                <PaymentForm
                  testId="advance-form"
                  today={data.today}
                  earliest={c.submittedOn ?? undefined}
                  maxPaise={BigInt(c.advanceRequestedPaise)}
                  submitLabel={t('recordAdvance')}
                  busy={advance.isPending}
                  onSubmit={(draft) => advance.mutate({ tripId, payment: draft })}
                />
              </div>
            )}
          </Card>
          {can.travel && startOn !== null && returnOn !== null && (
            <Card padding="md" data-testid="travelled-card">
              <h2 className="text-headline">{t('travelledTitle')}</h2>
              <p className="mt-1 mb-3 text-callout text-text-2">{t('travelledText')}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('startedOn')} required>
                  <DatePicker
                    value={startOn}
                    max={data.today}
                    today={data.today}
                    clearable={false}
                    onValueChange={(d) => {
                      if (!d) return;
                      setStartOn(d);
                      if (returnOn < d) setReturnOn(d);
                    }}
                  />
                </Field>
                <Field label={t('returnedOn')} required>
                  <DatePicker
                    value={returnOn}
                    min={startOn}
                    max={data.today}
                    today={data.today}
                    clearable={false}
                    onValueChange={(d) => d && setReturnOn(d)}
                  />
                </Field>
              </div>
              {((c.startsOn !== null && startOn < c.startsOn) ||
                (c.endsOn !== null && returnOn > c.endsOn)) && (
                <div className="mt-3">
                  <Field label={t('otherDates')} required>
                    <Textarea
                      value={otherDates}
                      rows={2}
                      maxLength={400}
                      onChange={(e) => setOtherDates(e.target.value)}
                      data-testid="other-dates-reason"
                    />
                  </Field>
                </div>
              )}
              <div className="mt-3">
                <Button
                  variant="primary"
                  loading={travelled.isPending}
                  onClick={() =>
                    travelled.mutate({
                      id: tripId,
                      startOn,
                      returnOn,
                      reason: otherDates.trim() || null,
                    })
                  }
                  data-testid="mark-travelled"
                >
                  {t('markTravelled')}
                </Button>
              </div>
            </Card>
          )}
          {!showSettlement && <BehalfCard data={data} tripId={tripId} refresh={refresh} />}
          {data.payments.length > 0 && !showSettlement && (
            <Card padding="md" data-testid="money-payments">
              <h2 className="mb-3 text-headline">{t('paymentsTitle')}</h2>
              <ul className="flex flex-col gap-2">
                {data.payments.map((x) => (
                  <li key={x.id} className="flex justify-between gap-2 text-callout">
                    <span>
                      {day(x.paidOn)} · {x.reference}
                      {x.recordedByName ? ` · ${x.recordedByName}` : ''}
                    </span>
                    <span className="num">{money(x.amountPaise)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {can.cancel && (
            <Card padding="md" data-testid="cancel-card">
              <h2 className="text-headline">{t('cancelTitle')}</h2>
              <p className="mt-1 mb-3 text-callout text-text-2">
                {c.advancePaidPaise ? t('cancelTextAdvance') : t('cancelText')}
              </p>
              <Field label={t('cancelReason')} hint={t('cancelReasonHint')}>
                <Textarea
                  value={reason}
                  rows={2}
                  maxLength={400}
                  onChange={(e) => setReason(e.target.value)}
                  data-testid="cancel-reason"
                />
              </Field>
              <div className="mt-3">
                <Button
                  variant="destructive-quiet"
                  loading={cancel.isPending}
                  disabled={c.status !== 'draft' && reason.trim().length < 3}
                  onClick={() => cancel.mutate({ id: tripId, reason })}
                  data-testid="cancel-trip"
                >
                  {t('cancel')}
                </Button>
              </div>
            </Card>
          )}
          {c.status === 'cancelled' && (
            <Banner tone="info" title={t('cancelledTitle')}>
              {c.cancelReason ?? ''}
            </Banner>
          )}
        </div>
      </TabPanel>
      {showSettlement && (
        <TabPanel value="settlement">
          <div className="flex flex-col gap-4">
            {data.actedForTraveller && data.settlement?.state !== 'confirmed' && (
              <Banner tone="info" title={behalf('acted')} />
            )}
            <BehalfCard data={data} tripId={tripId} refresh={refresh} />
            <SettlementPanel data={data} tripId={tripId} refresh={refresh} />
          </div>
        </TabPanel>
      )}
    </RecordPage>
  );
}
