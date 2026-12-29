'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  Field,
  Input,
  PageSkeleton,
  SegmentedControl,
  Select,
  Stepper,
  Textarea,
  WizardPage,
  toast,
  ConfirmDialog,
} from '@solarhr/ui';
import { ArrowLeft, ArrowRight, Check, Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { countLines, offered } from '@solarhr/module-expenses/client';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { putToSignedUrl } from '../documents/upload';
import { LoadError } from '../load-error';
import { BillForm, blankDraft, draftFromBill, draftFromPhoto, type BillDraft } from './bill-form';
import { DuplicateNote, ReadingNote } from './bill-photo';
import { BillFlags } from './flags';
import { useDay, useErrorText, useExpenseAccess, useMoney } from './hooks';
import type { BillView } from './hooks';
import {
  PendingPhotoCard,
  PhotoAdder,
  PhotoPreview,
  usePendingPhotos,
  type PendingPhoto,
} from './photo-bills';
import type { BillPosition } from './position';
import { saveBillAndFile } from './save-bill';
import { useAsk } from '../use-ask';

const STEPS = ['details', 'bills', 'review'] as const;

const paiseText = (value: bigint | null): string | null =>
  value === null ? null : value.toString();

/**
 * The new-claim flow (a Wizard): what it is for, then the bills one at a time with their limits in
 * view, then a review and the submit. A draft is saved as it goes, so leaving does not lose it; the
 * same flow edits a draft or a claim sent back.
 */
export function ClaimWizard({ claimId: existing }: { claimId?: string | undefined }) {
  const t = useTranslations('expenses.wizard');
  const tp = useTranslations('expenses.photo');
  const router = useRouter();
  const params = useSearchParams();
  const errorText = useErrorText();
  const money = useMoney();
  const day = useDay();
  const access = useExpenseAccess();
  const utils = trpc.useUtils();
  const [claimId, setClaimId] = useState<string | undefined>(existing);
  const [step, setStep] = useState(existing ? 1 : 0);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [purpose, setPurpose] = useState('');
  const [kind, setKind] = useState<'regular' | 'emergency'>(
    params.get('kind') === 'emergency' ? 'emergency' : 'regular',
  );
  const [note, setNote] = useState('');
  const [personId, setPersonId] = useState(params.get('person') ?? '');
  const [editing, setEditing] = useState<BillView | 'new' | null>(null);
  /** The photo whose line is being written. */
  const [checking, setChecking] = useState<PendingPhoto | null>(null);
  const removing = useAsk<string>();
  const [uploading, setUploading] = useState(false);
  /** A line that was saved while its file did not go up: the form is on it and says so. */
  const [unattached, setUnattached] = useState<{ billId: string; why: string } | null>(null);

  const claim = trpc.expenses.claims.get.useQuery(
    { id: claimId! },
    { enabled: Boolean(claimId), retry: false },
  );
  const todayQuery = trpc.expenses.claims.today.useQuery(undefined, { retry: false });
  const orgToday = claim.data?.today ?? todayQuery.data?.today ?? '';
  const categories = trpc.expenses.settings.dimensions.list.useQuery(
    { kind: 'category', on: orgToday, activeOnly: true },
    { enabled: Boolean(orgToday), retry: false },
  );
  const projects = trpc.expenses.settings.dimensions.list.useQuery(
    { kind: 'project', on: orgToday, activeOnly: true },
    { enabled: Boolean(orgToday), retry: false },
  );
  const centres = trpc.expenses.settings.dimensions.list.useQuery(
    { kind: 'cost_centre', on: orgToday, activeOnly: true },
    { enabled: Boolean(orgToday), retry: false },
  );
  const people = trpc.expenses.claims.people.useQuery(undefined, {
    enabled: access.raise && kind === 'emergency',
    retry: false,
  });
  const check = trpc.expenses.claims.check.useQuery(
    { id: claimId! },
    { enabled: Boolean(claimId) && step === 2, retry: false, gcTime: 0 },
  );

  const reading = trpc.expenses.photos.reading.useQuery(undefined, { retry: false });
  const pending = usePendingPhotos(claimId, step >= 1);

  const refresh = () => {
    void utils.expenses.claims.get.invalidate({ id: claimId! });
    void utils.expenses.claims.check.invalidate({ id: claimId! });
    void utils.expenses.photos.pending.invalidate({ claimId: claimId! });
    void utils.expenses.claims.mine.invalidate();
  };
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });

  const create = trpc.expenses.claims.create.useMutation({
    onSuccess: ({ id }) => {
      setClaimId(id);
      go(1);
    },
    onError: fail,
  });
  const update = trpc.expenses.claims.update.useMutation({
    onSuccess: () => {
      refresh();
      go(1);
    },
    onError: fail,
  });
  const addBill = trpc.expenses.bills.add.useMutation({ onError: fail });
  const updateBill = trpc.expenses.bills.update.useMutation({ onError: fail });
  const removeBill = trpc.expenses.bills.remove.useMutation({
    onSuccess: refresh,
    onError: fail,
  });
  const requestUpload = trpc.expenses.bills.upload.request.useMutation();
  const completeUpload = trpc.expenses.bills.upload.complete.useMutation();
  const submit = trpc.expenses.claims.submit.useMutation({
    onSuccess: ({ id }) => {
      toast({ title: t('submitted'), tone: 'positive' });
      router.push(`/staff/me/claims/${id}`);
    },
    onError: fail,
  });

  const go = (to: number) => {
    setDirection(to > step ? 1 : -1);
    setStep(to);
  };

  const uploadFile = async (billId: string, file: File, position: Promise<BillPosition> | null) => {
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
  };

  const saveBill = async (
    draft: BillDraft,
    file: File | null,
    position: Promise<BillPosition> | null,
  ) => {
    if (!claimId || draft.amount === null) return;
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
        editingId: editing && editing !== 'new' ? editing.id : null,
        add: () =>
          addBill.mutateAsync({
            claimId,
            bill: { ...bill, ...(checking ? { captureId: checking.captureId } : {}) },
          }),
        update: (billId) => updateBill.mutateAsync({ billId, bill }),
        attach: file ? (billId) => uploadFile(billId, file, position) : null,
      });
      setChecking(null);
      setEditing(attachError ? saved : null);
      setUnattached(attachError ? { billId: saved.id, why: errorText(attachError.error) } : null);
      refresh();
    } catch {
      // The mutation's own handler said what went wrong; the form stays as it is.
      refresh();
    } finally {
      setUploading(false);
    }
  };

  const waiting = pending.data ?? [];
  const data = claim.data;
  const bills = useMemo(() => data?.bills ?? [], [data]);
  const total = useMemo(() => bills.reduce((acc, b) => acc + BigInt(b.amountPaise), 0n), [bills]);
  const lineCounts = countLines(bills.map((b) => b.flags));
  const stepsDef = STEPS.map((id) => ({ id, label: t(`step.${id}` as never) }));

  if (existing && claim.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  if (existing && claim.isLoadingError) {
    return (
      <div className="p-6">
        <LoadError query={claim} title={errorText(claim.error)} />
      </div>
    );
  }
  if (data && !data.can.edit) {
    return (
      <div className="p-6">
        <Banner tone="info" title={t('notEditable')} />
      </div>
    );
  }

  const emergency = (data?.claim.kind ?? kind) === 'emergency';
  const detailsReady = purpose.trim().length >= 3 && (!emergency || note.trim().length >= 5);
  const purposeValue = data && !purpose ? data.claim.purpose : purpose;
  const noteValue = data && !note ? (data.claim.emergencyNote ?? '') : note;
  // What keeps the step's main button off, said in words under the step.
  const why =
    step === 0
      ? detailsReady || (data && purposeValue.trim().length >= 3)
        ? null
        : purposeValue.trim().length < 3
          ? t('need.purpose')
          : t('need.note')
      : bills.length === 0
        ? t('need.bill')
        : step === 1
          ? editing !== null || checking !== null
            ? t('need.openBill')
            : null
          : (check.data?.blocked ?? 0) > 0
            ? t('need.blocked')
            : (check.data?.needingReason ?? 0) > 0
              ? t('need.duplicate')
              : null;
  const describedBy = why ? 'why-blocked' : undefined;

  return (
    <WizardPage
      register="personal"
      header={{
        title: emergency ? t('titleEmergency') : t('title'),
        subtitle: t('subtitle'),
      }}
      stepper={
        <>
          {/* A refresh that failed leaves the claim on screen with the error above it. */}
          {existing && claim.isError && (
            <div className="mb-4">
              <LoadError query={claim} title={errorText(claim.error)} />
            </div>
          )}
          <Stepper
            label={t('stepperLabel')}
            steps={stepsDef}
            current={step}
            {...(claimId ? { onStepClick: go } : {})}
          />
        </>
      }
      stepKey={STEPS[step]!}
      direction={direction}
      summary={
        <Card padding="md" data-testid="claim-summary">
          <h2 className="text-headline">{t('summary')}</h2>
          <dl className="mt-3 flex flex-col gap-2 text-callout">
            <div className="flex justify-between gap-3">
              <dt className="text-text-2">{t('summaryBills')}</dt>
              <dd className="num">{bills.length}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-text-2">{t('summaryTotal')}</dt>
              <dd className="num text-headline" data-testid="summary-total">
                {money(total)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-text-2">{t('summaryFlagged')}</dt>
              <dd className="num">{lineCounts.overLimit}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-text-2">{t('summaryNeedingFile')}</dt>
              <dd className="num">{lineCounts.needingFile}</dd>
            </div>
          </dl>
          {data?.claim.serial && (
            <p className="mt-3 text-caption text-text-2">{data.claim.serial}</p>
          )}
        </Card>
      }
      footer={
        <>
          <Button
            variant="ghost"
            leading={<ArrowLeft />}
            disabled={step === 0 || (step === 1 && !data?.can.edit && !existing)}
            onClick={() => go(step - 1)}
          >
            {t('back')}
          </Button>
          {step === 0 && (
            <Button
              variant="primary"
              trailing={<ArrowRight />}
              disabled={!detailsReady && !(data && purposeValue.trim().length >= 3)}
              aria-describedby={describedBy}
              loading={create.isPending || update.isPending}
              onClick={() => {
                if (claimId) {
                  update.mutate({
                    id: claimId,
                    purpose: purposeValue,
                    emergencyNote: noteValue || null,
                  });
                } else {
                  create.mutate({
                    kind,
                    purpose,
                    ...(kind === 'emergency' ? { emergencyNote: note } : {}),
                    ...(personId ? { personId } : {}),
                  });
                }
              }}
            >
              {t('continue')}
            </Button>
          )}
          {step === 1 && (
            <Button
              variant="primary"
              trailing={<ArrowRight />}
              disabled={bills.length === 0 || editing !== null || checking !== null}
              aria-describedby={describedBy}
              onClick={() => go(2)}
            >
              {t('review')}
            </Button>
          )}
          {step === 2 && (
            <Button
              variant="primary"
              leading={<Check />}
              disabled={
                !claimId ||
                bills.length === 0 ||
                (check.data?.blocked ?? 0) > 0 ||
                (check.data?.needingReason ?? 0) > 0
              }
              aria-describedby={describedBy}
              loading={submit.isPending}
              onClick={() => submit.mutate({ id: claimId! })}
            >
              {t('submit')}
            </Button>
          )}
        </>
      }
    >
      {step === 0 && (
        <div className="flex flex-col gap-5" data-testid="wizard-details">
          {!existing && (
            <SegmentedControl
              aria-label={t('kind')}
              value={kind}
              onValueChange={setKind}
              options={[
                { value: 'regular', label: t('kindRegular') },
                { value: 'emergency', label: t('kindEmergency') },
              ]}
            />
          )}
          {emergency && (
            <Banner tone="warning" title={t('emergencyTitle')}>
              {t('emergencyText')}
            </Banner>
          )}
          {emergency && access.raise && !existing && (
            <Field label={t('onBehalf')} hint={t('onBehalfHint')}>
              <Select
                aria-label={t('onBehalf')}
                placeholder={t('forMyself')}
                options={[
                  { value: '__me', label: t('forMyself') },
                  ...(people.data ?? []).map((p) => ({ value: p.personId, label: p.name })),
                ]}
                value={personId || '__me'}
                onValueChange={(v) => setPersonId(v === '__me' ? '' : v)}
              />
            </Field>
          )}
          <Field label={t('purpose')} required hint={t('purposeHint')}>
            <Input
              value={purposeValue}
              maxLength={200}
              onChange={(e) => setPurpose(e.target.value)}
              data-testid="claim-purpose"
            />
          </Field>
          {emergency && (
            <Field label={t('whatHappened')} required hint={t('whatHappenedHint')}>
              <Textarea
                value={noteValue}
                maxLength={600}
                rows={4}
                onChange={(e) => setNote(e.target.value)}
              />
            </Field>
          )}
        </div>
      )}

      {step === 1 && data && (
        <div className="flex flex-col gap-4" data-testid="wizard-bills">
          {emergency && (
            <Banner tone="warning" title={t('emergencyBillsTitle')}>
              {t('emergencyBillsText')}
            </Banner>
          )}
          {data.claim.status === 'sent_back' && (
            <Banner tone="warning" title={t('sentBack')}>
              {data.events.filter((e) => e.action === 'sent_back').at(-1)?.note ?? ''}
            </Banner>
          )}
          <ul className="divide-y divide-border" aria-label={t('billsList')}>
            {bills.map((bill) => (
              <li key={bill.id}>
                <div className="pb-4 pt-3" data-testid="wizard-bill" data-line={bill.lineNo}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-headline">
                        {bill.lineNo}. {bill.categoryName}
                      </p>
                      <p className="text-callout text-text-2">
                        {bill.vendor} · {day(bill.billDate)}
                      </p>
                      <p className="text-callout text-text-2">{bill.description}</p>
                    </div>
                    <p className="num shrink-0 text-headline" data-testid="bill-amount">
                      {money(bill.amountPaise)}
                    </p>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <Badge tone={bill.hasFile ? 'positive' : 'neutral'} icon={false}>
                      {bill.hasFile ? t('fileAttached') : t('noFile')}
                    </Badge>
                    <BillFlags flags={bill.flags} inline />
                  </div>
                  <ReadingNote photo={bill.photo} />
                  <DuplicateNote bill={bill} editable onSaved={refresh} />
                  <div className="mt-3 flex gap-2">
                    <Button
                      size="sm"
                      leading={<Pencil />}
                      onClick={() => {
                        setChecking(null);
                        setEditing(bill);
                      }}
                    >
                      {t('edit')}
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive-quiet"
                      leading={<Trash2 />}
                      loading={removeBill.isPending && removeBill.variables?.billId === bill.id}
                      onClick={() => removing.ask(bill.id)}
                    >
                      {t('remove')}
                    </Button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
          {pending.isError && <LoadError query={pending} title={errorText(pending.error)} />}
          {waiting
            .filter((w) => w.captureId !== checking?.captureId)
            .map((w) => (
              <PendingPhotoCard
                key={w.captureId}
                photo={w}
                onCheck={(now) => {
                  setEditing(null);
                  setChecking(now);
                }}
                onDiscarded={refresh}
              />
            ))}
          {checking && (
            <div className="border-t border-border pt-4" data-testid="check-bill">
              <h2 className="mb-3 text-headline">{tp('newBill')}</h2>
              <BillForm
                key={checking.captureId}
                claimId={claimId!}
                today={orgToday}
                categories={categories.data ?? []}
                projects={projects.data ?? []}
                costCentres={centres.data ?? []}
                initial={draftFromPhoto(offered(checking.reading?.proposed ?? {}))}
                photo={{
                  preview: <PhotoPreview photo={checking} />,
                  read:
                    checking.reading?.state === 'done' ? offered(checking.reading.proposed) : null,
                  currency: checking.reading?.proposed.currency?.value,
                }}
                busy={uploading}
                submitLabel={t('saveBill')}
                onCancel={() => setChecking(null)}
                onSubmit={(draft, file, position) => void saveBill(draft, file, position)}
              />
            </div>
          )}
          {editing === null && !checking && reading.data?.available === 'ready' && claimId && (
            <PhotoAdder claimId={claimId} onAdded={refresh} />
          )}
          {editing === null ? (
            !checking && (
              <Button leading={<Plus />} onClick={() => setEditing('new')} data-testid="add-bill">
                {reading.data?.available === 'ready'
                  ? t('typeBill')
                  : bills.length === 0
                    ? t('addFirstBill')
                    : t('addAnotherBill')}
              </Button>
            )
          ) : (
            <div className="border-t border-border pt-4">
              <h2 className="mb-3 text-headline">
                {editing === 'new' ? t('newBill') : t('editBill', { n: editing.lineNo })}
              </h2>
              {editing !== 'new' && unattached?.billId === editing.id && (
                <div className="mb-3" data-testid="file-not-attached">
                  <Banner tone="warning" title={t('fileNotAttached')}>
                    {unattached.why}
                  </Banner>
                </div>
              )}
              <BillForm
                key={editing === 'new' ? 'new' : editing.id}
                claimId={claimId!}
                today={orgToday}
                categories={categories.data ?? []}
                projects={projects.data ?? []}
                costCentres={centres.data ?? []}
                initial={editing === 'new' ? blankDraft(orgToday) : draftFromBill(editing)}
                hasFile={editing !== 'new' && editing.hasFile}
                busy={uploading}
                submitLabel={editing === 'new' ? t('saveBill') : t('saveChanges')}
                onCancel={() => {
                  setEditing(null);
                  setUnattached(null);
                }}
                onSubmit={(draft, file, position) => void saveBill(draft, file, position)}
              />
            </div>
          )}
        </div>
      )}

      {step === 2 && data && (
        <div className="flex flex-col gap-4" data-testid="wizard-review">
          {check.isError && <LoadError query={check} title={errorText(check.error)} />}
          {pending.isError && <LoadError query={pending} title={errorText(pending.error)} />}
          {waiting.length > 0 && (
            <div data-testid="unused-photos">
              <Banner tone="warning" title={tp('unused', { count: waiting.length })} />
            </div>
          )}
          {check.data && check.data.blocked > 0 && (
            <Banner tone="negative" title={t('blockedTitle', { count: check.data.blocked })}>
              {t('blockedText')}
            </Banner>
          )}
          {check.data && check.data.blocked === 0 && check.data.exceptions > 0 && (
            <Banner tone="warning" title={t('exceptionTitle', { count: check.data.exceptions })}>
              {t('exceptionText')}
            </Banner>
          )}
          <p className="text-callout text-text-2">{purposeValue}</p>
          <ul className="divide-y divide-border border-t border-border">
            {bills.map((bill) => (
              <li key={bill.id} className="py-3" data-testid="review-bill">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-callout">
                    {bill.lineNo}. {bill.categoryName} · {bill.vendor} · {day(bill.billDate)}
                  </span>
                  <span className="num text-callout">{money(bill.amountPaise)}</span>
                </div>
                <div className="mt-1">
                  <BillFlags flags={bill.flags} />
                </div>
                <DuplicateNote bill={bill} editable onSaved={refresh} />
              </li>
            ))}
          </ul>
          <p className="flex justify-between border-t border-border pt-3 text-headline">
            <span>{t('summaryTotal')}</span>
            <span className="num" data-testid="review-total">
              {money(total)}
            </span>
          </p>
        </div>
      )}
      {why && (
        <p id="why-blocked" className="mt-4 text-callout text-text-2" data-testid="why-blocked">
          {why}
        </p>
      )}
      <ConfirmDialog
        open={removing.asked !== null}
        onOpenChange={removing.onOpenChange}
        title={t('removeTitle')}
        description={t('removeText')}
        confirmLabel={t('remove')}
        destructive
        onConfirm={() => removeBill.mutate({ billId: removing.asked! })}
      />
    </WizardPage>
  );
}
