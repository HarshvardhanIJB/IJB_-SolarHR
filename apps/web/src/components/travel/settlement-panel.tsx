'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  DatePicker,
  Field,
  SegmentedControl,
  Select,
  Skeleton,
  Textarea,
  toast,
  ConfirmDialog,
} from '@solarhr/ui';
import { MODES, TRAVEL_MODES, addDays } from '@solarhr/module-travel/client';
import { Check, Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { putToSignedUrl } from '../documents/upload';
import { LoadError } from '../load-error';
import {
  BillForm,
  blankDraft,
  draftFromBill,
  draftFromPhoto,
  type BillDraft,
} from '../expenses/bill-form';
import { onlyListed, savedLineDraft } from '../expenses/bill-draft';
import { DuplicateNote, PlaceNote, ReadingNote } from '../expenses/bill-photo';
import {
  PendingPhotoCard,
  PhotoAdder,
  PhotoPreview,
  usePendingPhotos,
  type PendingPhoto,
} from '../expenses/photo-bills';
import { saveBillAndFile } from '../expenses/save-bill';
import type { BillPosition } from '../expenses/position';
import { offered } from '@solarhr/module-expenses/client';
import { useDay, useErrorText, useMoney } from './hooks';
import type { LegView, LineView, TripDetail } from './hooks';
import { PaymentForm } from './payment-form';
import { useAsk } from '../use-ask';

type Kind = 'fare' | 'stay' | 'other';

interface FactsDraft {
  mode: string;
  travelClass: string;
  city: string;
  checkIn: string;
  checkOut: string;
}

const paiseText = (value: bigint | null): string | null =>
  value === null ? null : value.toString();

const RESULT_TONE = {
  within: 'positive',
  covered: 'positive',
  capped: 'warning',
  not_entitled: 'negative',
  facts_missing: 'negative',
  unchecked: 'neutral',
  allowance: 'accent',
} as const;

/**
 * The settlement (a Form): what was spent against the advance. Each bill is counted at no more than the
 * entitlement allows, the daily allowance comes from the dates, and the balance is what is paid to the
 * traveller or recovered from them. The traveller enters the bills and hands them in; finance confirms the
 * figures and records what is paid or given back until nothing is left.
 */
export function SettlementPanel({
  data,
  tripId,
  refresh,
}: {
  data: TripDetail;
  tripId: string;
  refresh: () => void;
}) {
  const t = useTranslations('travel.settle');
  const resultWords = useTranslations('travel.result');
  const expenseWords = useTranslations('expenses.wizard');
  const photoWords = useTranslations('expenses.photo');
  const expenseBillWords = useTranslations('expenses.bill');
  const kindWords = useTranslations('travel.kind');
  const claimWords = useTranslations('expenses.status');
  const modeWords = useTranslations('travel.modes');
  const classWords = useTranslations('travel.classes');
  const payWords = useTranslations('travel.payKind');
  const modePay = useTranslations('travel.payMode');
  const errorText = useErrorText();
  const money = useMoney();
  const day = useDay();
  const view = data.settlement!;
  const can = data.can;
  const today = data.today;
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  /** The photo whose line is being written. */
  const [checking, setChecking] = useState<PendingPhoto | null>(null);
  const removing = useAsk<string>();
  const [kind, setKind] = useState<Kind>('fare');
  // The nights of a hotel bill come from its dates, inside the days travelled, in a city of the route.
  const travelled = {
    from: data.trip.actualStartOn ?? data.trip.startsOn ?? today,
    to: data.trip.actualReturnOn ?? data.trip.endsOn ?? today,
  };
  const destinations = [...new Set(data.legs.filter((l) => !l.isReturn).map((l) => l.toCity))];
  const blankFacts = (): FactsDraft => ({
    mode: 'train',
    travelClass: '',
    city: destinations[0] ?? '',
    checkIn: travelled.from,
    checkOut: travelled.to,
  });
  const [facts, setFacts] = useState<FactsDraft>(blankFacts);
  const [uploading, setUploading] = useState(false);
  const [why, setWhy] = useState(data.trip.actualsReason ?? '');
  /** A line that was saved while its file did not go up: the form is on it and says so. */
  const [unattached, setUnattached] = useState<{
    billId: string;
    why: string;
    draft: BillDraft;
  } | null>(null);
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });

  const entitlement = trpc.travel.trips.entitlement.useQuery(
    // The policy of the trip's date: the one its bills are counted by.
    data.trip.startsOn ? { date: data.trip.startsOn } : undefined,
    { enabled: can.enterActuals, retry: false, staleTime: 60_000 },
  );
  const ent = entitlement.data;
  const claimId = view.claim?.id ?? null;
  const claim = trpc.expenses.claims.get.useQuery(
    { id: claimId! },
    { enabled: Boolean(claimId) && can.enterActuals, retry: false },
  );
  const categories = trpc.expenses.settings.dimensions.list.useQuery(
    { kind: 'category', on: today, activeOnly: true },
    { enabled: can.enterActuals, retry: false },
  );
  const projects = trpc.expenses.settings.dimensions.list.useQuery(
    { kind: 'project', on: today, activeOnly: true },
    { enabled: can.enterActuals, retry: false },
  );
  const centres = trpc.expenses.settings.dimensions.list.useQuery(
    { kind: 'cost_centre', on: today, activeOnly: true },
    { enabled: can.enterActuals, retry: false },
  );

  const reading = trpc.expenses.photos.reading.useQuery(undefined, {
    enabled: can.enterActuals,
    retry: false,
  });
  const pending = usePendingPhotos(claimId ?? undefined, can.enterActuals);
  const waiting = pending.data ?? [];
  const start = trpc.travel.settlement.start.useMutation({ onError: fail });
  const addBill = trpc.travel.settlement.addBill.useMutation({ onError: fail });
  const updateBill = trpc.travel.settlement.updateBill.useMutation({ onError: fail });
  const removeBill = trpc.travel.settlement.removeBill.useMutation({
    onSuccess: refresh,
    onError: fail,
  });
  const requestUpload = trpc.expenses.bills.upload.request.useMutation();
  const completeUpload = trpc.expenses.bills.upload.complete.useMutation();
  const submit = trpc.travel.settlement.submit.useMutation({
    onSuccess: () => {
      toast({ title: t('handedIn'), tone: 'positive' });
      refresh();
    },
    onError: fail,
  });
  const confirm = trpc.travel.settlement.confirm.useMutation({
    onSuccess: (done) => {
      toast({ title: t(done.sentForApproval ? 'sentForApproval' : 'confirmed'), tone: 'positive' });
      refresh();
    },
    onError: fail,
  });
  const pay = trpc.travel.settlement.pay.useMutation({
    onSuccess: () => {
      toast({ title: t('paymentSaved'), tone: 'positive' });
      refresh();
    },
    onError: fail,
  });
  const recovery = trpc.travel.settlement.recovery.useMutation({
    onSuccess: refresh,
    onError: fail,
  });

  // What the bill form could not read is said, with a way to ask again.
  const failed = [entitlement, claim, categories, projects, centres, pending].find(
    (q) => q.isError,
  );
  const fareCodes = ent?.fareCategories ?? [];
  const stayCodes = ent?.stayCategories ?? [];
  const categoryRows = (categories.data ?? []).filter((c) =>
    kind === 'fare'
      ? fareCodes.includes(c.code)
      : kind === 'stay'
        ? stayCodes.includes(c.code)
        : !fareCodes.includes(c.code) && !stayCodes.includes(c.code),
  );
  const factsReady =
    kind === 'fare'
      ? facts.travelClass !== ''
      : kind === 'stay'
        ? facts.city !== '' && facts.checkOut > facts.checkIn
        : true;

  // What applies to the bill being entered, said beside its amount.
  // A leg that went above the entitlement and was approved with the request: that is what counts.
  const approvedAbove = (code: 'mode_class' | 'hotel_cap', matches: (leg: LegView) => boolean) =>
    data.legs.find(
      (l) => matches(l) && data.trip.flags.some((f) => f.code === code && f.legNo === l.legNo),
    );
  const entitlementNote = (): string | undefined => {
    if (kind === 'fare') {
      const row = ent?.modes.find((m) => m.mode === facts.mode);
      if (!row) return undefined;
      const mode = modeWords(facts.mode as never);
      const classes = row.classes
        .filter((c) => c.allowed)
        .map((c) => classWords(c.travelClass as never));
      const own =
        classes.length > 0
          ? t('entitledFare', { mode, classes: classes.join(', ') })
          : t('entitledNoFare', { mode });
      const also = approvedAbove('mode_class', (l) => l.mode === facts.mode);
      return also
        ? `${own} ${t('approvedFare', { class: classWords(also.travelClass as never) })}`
        : own;
    }
    if (kind === 'stay') {
      // The cap of the trip's own route, by the grade the trip was asked under.
      const leg = data.legs.find((l) => !l.isReturn && l.toCity === facts.city);
      if (!leg) return undefined;
      const above = approvedAbove('hotel_cap', (l) => l.toCity === facts.city);
      if (above)
        return t('approvedStay', { city: facts.city, amount: money(above.hotelPerNightPaise) });
      return BigInt(leg.hotelCapPaise) > 0n
        ? t('entitledStay', { city: facts.city, amount: money(leg.hotelCapPaise) })
        : t('entitledNoStay', { city: facts.city });
    }
    return undefined;
  };

  const factsPayload = () =>
    kind === 'fare'
      ? { kind, mode: facts.mode as (typeof MODES)[number], travelClass: facts.travelClass }
      : kind === 'stay'
        ? { kind, city: facts.city, checkIn: facts.checkIn, checkOut: facts.checkOut }
        : { kind };

  const refreshBills = () => {
    refresh();
    void claim.refetch();
    void pending.refetch();
  };

  /** The kind of cost a read category belongs to. */
  const kindOfCategory = (code: string | undefined): Kind =>
    code && stayCodes.includes(code) ? 'stay' : code && fareCodes.includes(code) ? 'fare' : 'other';

  const checkPhoto = (photo: PendingPhoto) => {
    setKind(kindOfCategory(photo.reading?.proposed.categoryCode?.value));
    setFacts(blankFacts());
    setChecking(photo);
    setEditing('new');
  };

  const saveBill = async (
    draft: BillDraft,
    file: File | null,
    position: Promise<BillPosition> | null,
  ) => {
    if (draft.amount === null) return;
    if (!factsReady) {
      toast({ title: t('sayWhatFirst'), tone: 'negative' });
      return;
    }
    const bill = {
      billDate: draft.billDate,
      categoryCode: draft.categoryCode,
      vendor: draft.vendor,
      billNumber: draft.billNumber || null,
      description: draft.description,
      amountPaise: draft.amount.toString(),
      projectCode: draft.projectCode || null,
      costCentreCode: draft.costCentreCode || null,
      gstin: draft.gstin || null,
      taxableValuePaise: paiseText(draft.taxableValue),
      cgstPaise: paiseText(draft.cgst),
      sgstPaise: paiseText(draft.sgst),
      igstPaise: paiseText(draft.igst),
      cessPaise: paiseText(draft.cess),
    };
    try {
      setUploading(true);
      const { saved, attachError } = await saveBillAndFile({
        editingId: editing && editing !== 'new' ? editing : null,
        add: () =>
          addBill.mutateAsync({
            tripId,
            bill: { ...bill, ...(checking ? { captureId: checking.captureId } : {}) },
            facts: factsPayload(),
          }),
        update: (billId) => updateBill.mutateAsync({ tripId, billId, bill, facts: factsPayload() }),
        attach: file
          ? async (billId) => {
              const ticket = await requestUpload.mutateAsync({
                billId,
                fileName: file.name,
                mediaType: file.type,
                sizeBytes: file.size,
              });
              await putToSignedUrl(ticket.url, ticket.headers, file, () => undefined);
              await completeUpload.mutateAsync({
                billId,
                intentId: ticket.intentId,
                ...(position ? { position: await position } : {}),
              });
            }
          : null,
      });
      // The form goes on with what was typed: the saved line may not be on the screen yet.
      setUnattached(
        attachError ? { billId: saved.id, why: errorText(attachError.error), draft } : null,
      );
      setChecking(null);
      setEditing(attachError ? saved.id : null);
      refreshBills();
    } catch {
      // The mutation's own handler said what went wrong; the form stays as it is.
      refresh();
    } finally {
      setUploading(false);
    }
  };

  const openNew = async () => {
    try {
      if (!claimId) await start.mutateAsync({ tripId });
      refresh();
      setKind('fare');
      setFacts(blankFacts());
      setChecking(null);
      setEditing('new');
    } catch {
      // The mutation's own handler already said what went wrong.
    }
  };

  const openEdit = (line: LineView) => {
    // Never the waiting photo's values over a line that is being edited.
    setChecking(null);
    if (!line.billId || !line.facts) {
      setKind('other');
    } else {
      setKind(line.facts.kind as Kind);
      setFacts({
        mode: line.facts.mode ?? 'train',
        travelClass: line.facts.travelClass ?? '',
        city: line.facts.city ?? destinations[0] ?? '',
        checkIn: line.facts.checkIn ?? travelled.from,
        checkOut: line.facts.checkOut ?? travelled.to,
      });
    }
    setEditing(line.billId);
  };

  const editingBill =
    editing && editing !== 'new' ? claim.data?.bills.find((b) => b.id === editing) : undefined;
  const lineDraft =
    editing && editing !== 'new'
      ? savedLineDraft(editing, unattached, editingBill ? draftFromBill(editingBill) : null)
      : null;
  const closeForm = () => {
    setEditing(null);
    setChecking(null);
    setUnattached(null);
  };

  const balance = BigInt(view.balancePaise);
  const outstanding = BigInt(view.outstandingPaise);
  const settled = view.state === 'confirmed' && outstanding === 0n;
  const editable = can.enterActuals && view.state === 'preview';

  const lineLabel = (line: LineView): string => {
    if (line.kind === 'allowance') {
      return t('allowanceLine', {
        city: String(line.detail.city ?? ''),
        days: Number(line.detail.days ?? 0),
        rate: money(String(line.detail.rate ?? '0')),
      });
    }
    return `${line.bill?.lineNo ?? ''}. ${line.bill?.categoryName ?? ''} · ${line.bill?.vendor ?? ''} · ${day(line.bill?.billDate)}`;
  };

  return (
    <div className="flex flex-col gap-4" data-testid="settlement">
      {view.state === 'preview' && view.waiting === 'actuals' && can.enterActuals && (
        <Banner tone="info" title={t('enterTitle')}>
          {t('enterText')}
        </Banner>
      )}
      {view.state === 'preview' && view.waiting === 'claim' && (
        <Banner tone="info" title={t('waitingClaimTitle')}>
          {t('waitingClaimText', {
            status: claimWords((view.claim?.status ?? 'submitted') as never),
          })}
        </Banner>
      )}
      {view.state === 'preview' && view.withManager && (
        <Banner tone="info" title={t('approvalTitle')}>
          {t('approvalText')}
        </Banner>
      )}
      {view.state === 'preview' && data.trip.actualsReview.length > 0 && (
        <Banner tone="warning" title={t('reviewTitle')}>
          <ul className="list-disc pl-5" data-testid="actuals-review">
            {data.trip.actualsReview.map((code) => (
              <li key={code}>{t(`review.${code}` as never)}</li>
            ))}
          </ul>
          {data.trip.actualsReason && <p className="mt-1">{data.trip.actualsReason}</p>}
        </Banner>
      )}
      {view.claim?.status === 'sent_back' && (
        <Banner tone="warning" title={t('sentBackTitle')}>
          {t('sentBackText')}
        </Banner>
      )}
      {view.state === 'preview' && view.final && !can.confirm && !can.enterActuals && (
        <Banner tone="info" title={t('readyTitle')}>
          {t('readyText')}
        </Banner>
      )}

      <Card padding="md" data-testid="settlement-figures">
        <h2 className="text-headline">{t('figures')}</h2>
        <dl className="mt-3 flex flex-col gap-2 text-callout">
          <div className="flex justify-between gap-3">
            <dt className="text-text-2">{t('bills')}</dt>
            <dd className="num" data-testid="settle-bills">
              {money(view.billsPaise)}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-text-2">{t('allowance')}</dt>
            <dd className="num" data-testid="settle-allowance">
              {money(view.allowancePaise)}
            </dd>
          </div>
          <div className="flex justify-between gap-3 border-t border-border pt-2">
            <dt>{t('actuals')}</dt>
            <dd className="num" data-testid="settle-actuals">
              {money(view.actualsPaise)}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-text-2">{t('advance')}</dt>
            <dd className="num" data-testid="settle-advance">
              − {money(view.advancePaise)}
            </dd>
          </div>
          <div className="flex justify-between gap-3 border-t border-border pt-2">
            <dt className="text-headline">{t('balance')}</dt>
            <dd className="num text-headline" data-testid="settle-balance">
              {money(view.balancePaise)}
            </dd>
          </div>
        </dl>
        {BigInt(view.refundDuePaise) > 0n && (
          <p className="mt-3 text-callout text-warning" data-testid="refund-due">
            {t('refundDue', { amount: money(view.refundDuePaise) })}
          </p>
        )}
        <p className="mt-3 text-callout" data-testid="settle-meaning">
          {balance > 0n
            ? t('meansPay', { amount: money(view.balancePaise) })
            : balance < 0n
              ? t('meansRecover', { amount: money((-balance).toString()) })
              : t('meansNothing')}
        </p>
        {view.state === 'confirmed' && (
          <p className="mt-2 text-caption text-text-2" data-testid="settle-outstanding">
            {settled
              ? t('settledOn', { date: day(data.trip.settledOn) })
              : outstanding > 0n
                ? t('stillToPay', { amount: money(view.outstandingPaise) })
                : t('stillToRecover', { amount: money((-outstanding).toString()) })}
          </p>
        )}
      </Card>

      <ul className="flex flex-col gap-3" aria-label={t('lines')}>
        {view.lines.map((line) => (
          <li key={line.lineNo}>
            <Card padding="md" data-testid="settle-line" data-result={line.result}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-callout">{lineLabel(line)}</p>
                  {line.bill && <p className="text-caption text-text-2">{line.bill.description}</p>}
                  {line.facts && line.facts.kind === 'fare' && (
                    <p className="text-caption text-text-2">
                      {modeWords((line.facts.mode ?? 'train') as never)} ·{' '}
                      {classWords((line.facts.travelClass ?? 'sleeper') as never)}
                    </p>
                  )}
                  {line.facts && line.facts.kind === 'stay' && (
                    <p className="text-caption text-text-2">
                      {t('stay', { city: line.facts.city ?? '', nights: line.facts.nights ?? 0 })}
                    </p>
                  )}
                </div>
                <p className="num shrink-0 text-headline" data-testid="line-payable">
                  {money(line.payablePaise)}
                </p>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <Badge tone={RESULT_TONE[line.result]} icon={false}>
                  <span data-testid="line-result">{resultWords(line.result as never)}</span>
                </Badge>
                {line.kind === 'bill' &&
                  BigInt(line.acceptedPaise) !== BigInt(line.claimedPaise) && (
                    <span className="text-caption text-text-2">
                      {t('accepted', {
                        accepted: money(line.acceptedPaise),
                        claimed: money(line.claimedPaise),
                      })}
                    </span>
                  )}
                {line.limitPaise !== null && line.kind === 'bill' && (
                  <span className="text-caption text-text-2">
                    {t('limit', { amount: money(line.limitPaise) })}
                  </span>
                )}
              </div>
              {claim.data?.bills
                .filter((b) => b.id === line.billId)
                .map((b) => (
                  <div key={b.id}>
                    <ReadingNote photo={b.photo} />
                    <PlaceNote place={b.photo?.location} />
                    <DuplicateNote bill={b} editable={editable} onSaved={refreshBills} />
                  </div>
                ))}
              {editable && line.kind === 'bill' && line.billId && (
                <div className="mt-3 flex gap-2">
                  <Button size="sm" leading={<Pencil />} onClick={() => openEdit(line)}>
                    {t('edit')}
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    leading={<Trash2 />}
                    loading={removeBill.isPending && removeBill.variables?.billId === line.billId}
                    onClick={() => removing.ask(line.billId!)}
                  >
                    {t('remove')}
                  </Button>
                </div>
              )}
            </Card>
          </li>
        ))}
      </ul>

      {editable && editing === null && can.submitActuals && view.needsReason && (
        <Field label={t('whyMore')} hint={t('whyMoreHint')} required>
          <Textarea
            value={why}
            rows={2}
            maxLength={400}
            onChange={(e) => setWhy(e.target.value)}
            data-testid="actuals-reason"
          />
        </Field>
      )}

      {editable && failed && <LoadError query={failed} title={errorText(failed.error)} />}

      {editable &&
        waiting
          .filter((w) => w.captureId !== checking?.captureId)
          .map((w) => (
            <PendingPhotoCard
              key={w.captureId}
              photo={w}
              onCheck={checkPhoto}
              onDiscarded={refreshBills}
            />
          ))}

      {editable && editing === null && can.submitActuals && waiting.length > 0 && (
        <div data-testid="unused-photos">
          <Banner tone="warning" title={photoWords('unused', { count: waiting.length })} />
        </div>
      )}

      {editable && editing === null && reading.data?.available === 'ready' && claimId && (
        <PhotoAdder claimId={claimId} onAdded={refreshBills} />
      )}

      {editable && editing === null && (
        <div className="flex flex-wrap gap-2">
          {reading.data?.available === 'ready' && !claimId && (
            <Button
              loading={start.isPending}
              onClick={() => start.mutate({ tripId }, { onSuccess: refresh })}
            >
              {expenseWords('addPhotoBill')}
            </Button>
          )}
          <Button
            leading={<Plus />}
            loading={start.isPending}
            onClick={() => void openNew()}
            data-testid="add-actual"
          >
            {view.lines.some((l) => l.kind === 'bill') ? t('addAnother') : t('addFirst')}
          </Button>
          {can.submitActuals && (
            <Button
              variant="primary"
              leading={<Check />}
              loading={submit.isPending}
              onClick={() => submit.mutate({ tripId, reason: why.trim() || null })}
              data-testid="hand-in"
            >
              {view.lines.some((l) => l.kind === 'bill') ? t('handIn') : t('handInNone')}
            </Button>
          )}
        </div>
      )}

      {editable && editing !== null && claimId && (
        <Card padding="md" data-testid="actual-form">
          <h2 className="mb-3 text-headline">{editing === 'new' ? t('newBill') : t('editBill')}</h2>
          {unattached?.billId === editing && (
            <div className="mb-3" data-testid="file-not-attached">
              <Banner tone="warning" title={expenseWords('fileNotAttached')}>
                {unattached.why}
              </Banner>
            </div>
          )}
          <div className="mb-4 flex flex-col gap-4">
            <Field label={t('whatIsIt')}>
              <SegmentedControl
                aria-label={t('whatIsIt')}
                value={kind}
                onValueChange={(v) => {
                  if (editing === 'new') setKind(v);
                }}
                options={[
                  { value: 'fare', label: kindWords('fare') },
                  { value: 'stay', label: kindWords('stay') },
                  { value: 'other', label: kindWords('other') },
                ]}
              />
            </Field>
            {kind === 'fare' && (
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('howTravelled')} required>
                  <Select
                    aria-label={t('howTravelled')}
                    options={MODES.map((m) => ({ value: m, label: modeWords(m as never) }))}
                    value={facts.mode}
                    onValueChange={(v) => setFacts((f) => ({ ...f, mode: v, travelClass: '' }))}
                  />
                </Field>
                <Field label={t('whichClass')} required>
                  <Select
                    aria-label={t('whichClass')}
                    placeholder={t('classPlaceholder')}
                    options={(TRAVEL_MODES[facts.mode as keyof typeof TRAVEL_MODES] ?? []).map(
                      (cls) => {
                        const allowed =
                          ent?.modes
                            .find((m) => m.mode === facts.mode)
                            ?.classes.find((c) => c.travelClass === cls)?.allowed ?? true;
                        return {
                          value: cls,
                          label: `${classWords(cls as never)} · ${allowed ? t('within') : t('above')}`,
                        };
                      },
                    )}
                    {...(facts.travelClass ? { value: facts.travelClass } : {})}
                    onValueChange={(v) => setFacts((f) => ({ ...f, travelClass: v }))}
                  />
                </Field>
              </div>
            )}
            {kind === 'stay' && (
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label={t('city')} required>
                  <Select
                    aria-label={t('city')}
                    options={destinations.map((city) => ({ value: city, label: city }))}
                    {...(facts.city ? { value: facts.city } : {})}
                    onValueChange={(v) => setFacts((f) => ({ ...f, city: v }))}
                  />
                </Field>
                <Field label={t('checkIn')} required>
                  <DatePicker
                    value={facts.checkIn}
                    min={travelled.from}
                    max={addDays(travelled.to, -1)}
                    today={today}
                    clearable={false}
                    onValueChange={(d) =>
                      d &&
                      setFacts((f) => ({
                        ...f,
                        checkIn: d,
                        checkOut: f.checkOut > d ? f.checkOut : addDays(d, 1),
                      }))
                    }
                  />
                </Field>
                <Field label={t('checkOut')} required hint={t('nightsHint')}>
                  <DatePicker
                    value={facts.checkOut}
                    min={addDays(facts.checkIn, 1)}
                    max={travelled.to}
                    today={today}
                    clearable={false}
                    onValueChange={(d) => d && setFacts((f) => ({ ...f, checkOut: d }))}
                  />
                </Field>
              </div>
            )}
          </div>
          {editing !== 'new' && !lineDraft ? (
            // A saved line whose values are not here: wait for them.
            <div className="flex flex-col items-start gap-3" data-testid="line-waiting">
              {claim.isError && <LoadError query={claim} title={errorText(claim.error)} />}
              {!claim.isError && <Skeleton className="h-40 w-full" rounded="card" />}
              <Button size="sm" variant="ghost" onClick={closeForm}>
                {expenseBillWords('cancel')}
              </Button>
            </div>
          ) : (
            <BillForm
              // The first values are read once: the form starts again when the fare and hotel categories arrive.
              key={`${editing}-${kind}-${ent ? 'ready' : 'loading'}-${checking?.captureId ?? ''}`}
              claimId={claimId}
              today={today}
              categories={categoryRows}
              projects={projects.data ?? []}
              costCentres={centres.data ?? []}
              {...(checking
                ? {
                    photo: {
                      preview: <PhotoPreview photo={checking} />,
                      currency: checking.reading?.proposed.currency?.value,
                      read:
                        checking.reading?.state === 'done'
                          ? offered(checking.reading.proposed)
                          : null,
                    },
                  }
                : {})}
              initial={
                checking
                  ? onlyListed(
                      draftFromPhoto(offered(checking.reading?.proposed ?? {})),
                      categoryRows.map((c) => c.code),
                      kind === 'fare'
                        ? (fareCodes[0] ?? '')
                        : kind === 'stay'
                          ? (stayCodes[0] ?? '')
                          : '',
                    )
                  : (lineDraft ?? {
                      ...blankDraft(today),
                      categoryCode:
                        kind === 'fare'
                          ? (fareCodes[0] ?? '')
                          : kind === 'stay'
                            ? (stayCodes[0] ?? '')
                            : '',
                    })
              }
              hasFile={Boolean(editingBill?.hasFile)}
              busy={uploading}
              submitLabel={editing === 'new' ? t('saveBill') : t('saveChanges')}
              entitlementNote={entitlementNote()}
              onCancel={closeForm}
              onSubmit={(draft, file, position) => void saveBill(draft, file, position)}
            />
          )}
        </Card>
      )}

      {can.confirm && (
        <Card padding="md" data-testid="confirm-card">
          <h2 className="text-headline">{t('confirmTitle')}</h2>
          <p className="mt-1 text-callout text-text-2">{t('confirmText')}</p>
          <div className="mt-3">
            <Button
              variant="primary"
              loading={confirm.isPending}
              onClick={() => confirm.mutate({ tripId })}
              data-testid="confirm-settlement"
            >
              {t('confirm')}
            </Button>
          </div>
        </Card>
      )}

      {can.payBalance && (
        <Card padding="md" data-testid="pay-card">
          <h2 className="text-headline">
            {t(BigInt(view.refundDuePaise) > 0n ? 'refundTitle' : 'payTitle')}
          </h2>
          <p className="mt-1 mb-3 text-callout text-text-2">{t('payText')}</p>
          <PaymentForm
            testId="pay-form"
            today={today}
            maxPaise={outstanding}
            submitLabel={t('recordPayment')}
            busy={pay.isPending}
            onSubmit={(draft) => pay.mutate({ tripId, kind: 'balance', payment: draft })}
          />
        </Card>
      )}

      {can.chooseRecovery && (
        <Card padding="md" data-testid="recovery-card">
          <h2 className="text-headline">{t('recoveryTitle')}</h2>
          <p className="mt-1 mb-3 text-callout text-text-2">{t('recoveryText')}</p>
          <SegmentedControl
            aria-label={t('recoveryTitle')}
            value={view.recoveryRoute ?? 'repayment'}
            onValueChange={(v) =>
              recovery.mutate({ tripId, route: v === 'salary' ? 'salary' : 'repayment' })
            }
            options={[
              { value: 'repayment', label: t('byRepayment') },
              { value: 'salary', label: t('bySalary') },
            ]}
          />
          {view.recoveryRoute === 'salary' && BigInt(view.payrollCarriedPaise) > 0n && (
            <p className="mt-3 text-callout" data-testid="payroll-carried">
              {t('carried', { amount: money(view.payrollCarriedPaise) })}
            </p>
          )}
          {view.recoveryRoute === 'salary' && (
            <p className="mt-3 text-callout text-text-2" data-testid="salary-note">
              {t('salaryNote')}
            </p>
          )}
        </Card>
      )}

      {can.repay && (
        <Card padding="md" data-testid="repay-card">
          <h2 className="text-headline">{t('repayTitle')}</h2>
          <p className="mt-1 mb-3 text-callout text-text-2">
            {BigInt(view.repayablePaise) > 0n ? t('repayText') : t('heldByPayroll')}
          </p>
          {BigInt(view.repayablePaise) > 0n && (
            <PaymentForm
              testId="repay-form"
              today={today}
              maxPaise={BigInt(view.repayablePaise)}
              submitLabel={t('recordRepayment')}
              busy={pay.isPending}
              onSubmit={(draft) => pay.mutate({ tripId, kind: 'repayment', payment: draft })}
            />
          )}
        </Card>
      )}

      {data.payments.length > 0 && (
        <Card padding="md" data-testid="payments-card">
          <h2 className="mb-3 text-headline">{t('payments')}</h2>
          <ul className="flex flex-col gap-2">
            {data.payments.map((x) => (
              <li
                key={x.id}
                className="flex flex-wrap items-center justify-between gap-2 text-callout"
                data-testid="payment-row"
                data-kind={x.kind}
              >
                <span>
                  {payWords(x.kind as never)} · {day(x.paidOn)} · {modePay(x.mode as never)} ·{' '}
                  {x.reference}
                  {x.recordedByName ? ` · ${x.recordedByName}` : ''}
                </span>
                <span className="num">{money(x.amountPaise)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <ConfirmDialog
        open={removing.asked !== null}
        onOpenChange={removing.onOpenChange}
        title={t('removeTitle')}
        description={t('removeText')}
        confirmLabel={t('remove')}
        destructive
        onConfirm={() => removeBill.mutate({ tripId, billId: removing.asked! })}
      />
    </div>
  );
}
