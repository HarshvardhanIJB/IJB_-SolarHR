'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Combobox,
  DatePicker,
  DescriptionList,
  Field,
  GradePill,
  Input,
  MoneyInput,
  RadioGroup,
  Select,
  Skeleton,
  Stepper,
  Textarea,
  WizardPage,
  formatDate,
  formatMoney,
  toast,
} from '@solarhr/ui';
import { ArrowLeft, ArrowRight, Send } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { SECTION_PATHS, useHiringErrorText, useLookups, type RouterOutputs } from './hooks';
import { useOrgToday } from '../org-today';

type Requisition = RouterOutputs['hiring']['requisitions']['get'];

const NONE = '__none__';
const STEPS = ['reason', 'budget', 'people', 'why', 'review'] as const;
type Step = (typeof STEPS)[number];

/**
 * New requisition: a wizard that works on a draft. Without a draft it asks which seat (an
 * existing vacant one, or a new seat proposed with the requisition) and creates the draft; with
 * one it walks through the reason, budget and timing, people and justification, then sends it
 * for approval. The seat's grade, department and the rest come from the seat and are shown, never
 * retyped. Every step is saved when you continue.
 */
export function RequisitionWizard({ draftId }: { draftId?: string }) {
  if (!draftId) return <SeatStep />;
  return <DraftSteps draftId={draftId} />;
}

// ── step 0: which seat ───────────────────────────────────────────────────────────────────────────

function SeatStep() {
  const t = useTranslations('hiring.wizard');
  const router = useRouter();
  const params = useSearchParams();
  const errorText = useHiringErrorText();
  const lookups = useLookups();
  const seats = trpc.hiring.requisitions.hireableSeats.useQuery(undefined, { retry: false });
  const positions = trpc.org.positions.list.useQuery(undefined, { retry: false });
  const [kind, setKind] = useState<'existing' | 'new'>('existing');
  const [seatId, setSeatId] = useState<string | null>(params.get('seat'));
  const [title, setTitle] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [gradeId, setGradeId] = useState('');
  const [entityId, setEntityId] = useState(NONE);
  const [locationId, setLocationId] = useState(NONE);
  const [reportsTo, setReportsTo] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  const orNull = (value: string) => (value === NONE ? null : value);
  const go = (id: string) => router.replace(`${SECTION_PATHS.requisitions}/${id}/edit`);
  const onError = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const start = trpc.hiring.requisitions.startFromSeat.useMutation({
    onSuccess: (r) => go(r.id),
    onError,
  });
  const create = trpc.hiring.requisitions.create.useMutation({
    onSuccess: (r) => go(r.id),
    onError,
  });

  const seatOptions = useMemo(
    () =>
      (seats.data ?? []).map((seat) => ({
        value: seat.positionId,
        label: seat.title,
        hint: `${seat.code} · ${lookups.department(seat.departmentId)}`,
        keywords: [seat.code, lookups.department(seat.departmentId)],
      })),
    [seats.data, lookups],
  );
  const chosen = (seats.data ?? []).find((s) => s.positionId === seatId);
  const newReady = title.trim().length > 0 && departmentId && gradeId;
  const ready = kind === 'existing' ? Boolean(seatId) : Boolean(newReady);

  const next = () => {
    setTouched(true);
    if (!ready) return;
    if (kind === 'existing') start.mutate({ positionId: seatId! });
    else
      create.mutate({
        newSeat: {
          title: title.trim(),
          departmentId,
          gradeId,
          legalEntityId: orNull(entityId),
          locationId: orNull(locationId),
          reportsToPositionId: reportsTo,
        },
      });
  };

  return (
    <WizardPage
      header={{
        title: t('title'),
        subtitle: t('seatSubtitle'),
        back: { href: SECTION_PATHS.requisitions, label: t('back') },
      }}
      stepper={
        <Stepper
          label={t('steps.label')}
          current={0}
          steps={[
            { id: 'seat', label: t('steps.seat') },
            ...STEPS.map((id) => ({ id, label: t(`steps.${id}`) })),
          ]}
        />
      }
      stepKey="seat"
      direction={1}
      summary={
        <Card>
          <CardHeader title={t('summary.title')} subtitle={t('summary.seatHint')} />
          {kind === 'existing' && chosen ? (
            <DescriptionList
              items={[
                { label: t('summary.seat'), value: chosen.title },
                { label: t('summary.code'), value: <span className="num">{chosen.code}</span> },
                { label: t('summary.department'), value: lookups.department(chosen.departmentId) },
                {
                  label: t('summary.grade'),
                  value: <GradePill grade={lookups.grade(chosen.gradeId)} />,
                },
              ]}
            />
          ) : (
            <p className="text-callout text-text-2">{t('summary.empty')}</p>
          )}
        </Card>
      }
      footer={
        <>
          <span />
          <Button
            variant="primary"
            trailing={<ArrowRight />}
            loading={start.isPending || create.isPending}
            onClick={next}
          >
            {t('continue')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-6">
        <div>
          <h2 className="text-title-2">{t('seat.title')}</h2>
          <p className="mt-1 text-callout text-text-2">{t('seat.body')}</p>
        </div>
        <RadioGroup
          variant="cards"
          value={kind}
          onValueChange={(v) => setKind(v as 'existing' | 'new')}
          aria-label={t('seat.title')}
          options={[
            { value: 'existing', label: t('seat.existing'), description: t('seat.existingHint') },
            { value: 'new', label: t('seat.new'), description: t('seat.newHint') },
          ]}
        />
        {kind === 'existing' ? (
          <Field
            label={t('seat.pick')}
            required
            {...(touched && !seatId ? { error: t('required') } : {})}
          >
            {seats.isLoading ? (
              <Skeleton className="h-10" />
            ) : seats.isLoadingError ? (
              <LoadError query={seats} />
            ) : (
              <Combobox
                value={seatId}
                onValueChange={setSeatId}
                options={seatOptions}
                placeholder={t('seat.placeholder')}
                searchPlaceholder={t('seat.search')}
                emptyText={t('seat.none')}
                aria-label={t('seat.pick')}
              />
            )}
          </Field>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t('seat.jobTitle')}
              required
              className="sm:col-span-2"
              {...(touched && !title.trim() ? { error: t('required') } : {})}
            >
              <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} />
            </Field>
            <Field
              label={t('summary.department')}
              required
              {...(touched && !departmentId ? { error: t('required') } : {})}
            >
              <Select
                value={departmentId}
                onValueChange={setDepartmentId}
                placeholder={t('choose')}
                options={lookups.departments.map((d) => ({ value: d.id, label: d.name }))}
              />
            </Field>
            <Field
              label={t('summary.grade')}
              required
              {...(touched && !gradeId ? { error: t('required') } : {})}
            >
              <Select
                value={gradeId}
                onValueChange={setGradeId}
                placeholder={t('choose')}
                options={lookups.grades.map((g) => ({ value: g.id, label: g.label }))}
              />
            </Field>
            <Field label={t('seat.entity')} optionalLabel={t('optional')}>
              <Select
                value={entityId}
                onValueChange={setEntityId}
                options={[
                  { value: NONE, label: t('none') },
                  ...lookups.entities.map((e) => ({
                    value: e.id,
                    label: `${e.code} · ${e.legalName}`,
                  })),
                ]}
              />
            </Field>
            <Field label={t('summary.location')} optionalLabel={t('optional')}>
              <Select
                value={locationId}
                onValueChange={setLocationId}
                options={[
                  { value: NONE, label: t('none') },
                  ...lookups.locations.map((l) => ({ value: l.id, label: l.name })),
                ]}
              />
            </Field>
            <Field
              label={t('seat.reportsTo')}
              optionalLabel={t('optional')}
              className="sm:col-span-2"
            >
              <Combobox
                value={reportsTo}
                onValueChange={setReportsTo}
                options={(positions.data ?? [])
                  .filter((p) => p.status !== 'closed')
                  .map((p) => ({ value: p.positionId, label: p.title, hint: p.code }))}
                placeholder={t('choose')}
                searchPlaceholder={t('seat.search')}
                emptyText={t('seat.none')}
                aria-label={t('seat.reportsTo')}
              />
            </Field>
            <Banner tone="info" title={t('seat.newNoteTitle')} className="sm:col-span-2">
              {t('seat.newNote')}
            </Banner>
          </div>
        )}
      </div>
    </WizardPage>
  );
}

// ── steps 1 to 5: the draft ──────────────────────────────────────────────────────────────────────

function DraftSteps({ draftId }: { draftId: string }) {
  const query = trpc.hiring.requisitions.get.useQuery({ id: draftId }, { retry: false });
  const router = useRouter();
  const t = useTranslations('hiring.wizard');
  useEffect(() => {
    if (query.data && query.data.state !== 'draft') {
      router.replace(`${SECTION_PATHS.requisitions}/${draftId}`);
    }
  }, [query.data, draftId, router]);
  if (query.isLoadingError) {
    return (
      <div className="mx-auto max-w-(--container-content) p-6">
        <LoadError query={query} />
      </div>
    );
  }
  if (query.isLoading || !query.data) {
    return (
      <div className="mx-auto max-w-(--container-content) p-6">
        <Skeleton className="h-96" rounded="card" aria-label={t('loading')} />
      </div>
    );
  }
  return <DraftForm draft={query.data} />;
}

function DraftForm({ draft }: { draft: Requisition }) {
  const t = useTranslations('hiring.wizard');
  const router = useRouter();
  const errorText = useHiringErrorText();
  const lookups = useLookups();
  const utils = trpc.useUtils();
  const today = useOrgToday();
  const staff = trpc.hiring.requisitions.staffChoices.useQuery(undefined, { retry: false });
  const [index, setIndex] = useState(0);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [touched, setTouched] = useState(false);

  const [reason, setReason] = useState<'new_seat' | 'replacement'>(draft.reason);
  const [leftOn, setLeftOn] = useState<string | null>(draft.replacedLeftOn);
  const [min, setMin] = useState<bigint | null>(
    BigInt(draft.budgetMinPaise) > 0n ? BigInt(draft.budgetMinPaise) : null,
  );
  const [max, setMax] = useState<bigint | null>(
    BigInt(draft.budgetMaxPaise) > 0n ? BigInt(draft.budgetMaxPaise) : null,
  );
  const [target, setTarget] = useState<string | null>(draft.targetJoinDate);
  const [manager, setManager] = useState<string | null>(draft.hiringManager?.id ?? null);
  const [recruiter, setRecruiter] = useState<string | null>(draft.recruiter?.id ?? null);
  const [why, setWhy] = useState(draft.justification);

  const step: Step = STEPS[index]!;
  const onError = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const update = trpc.hiring.requisitions.update.useMutation({ onError });
  const submit = trpc.hiring.requisitions.submit.useMutation({ onError });

  const people = useMemo(
    () => (staff.data ?? []).map((u) => ({ value: u.id, label: u.name })),
    [staff.data],
  );
  const patch = () => ({
    ...(draft.positionId ? { reason } : {}),
    replacedLeftOn: reason === 'replacement' ? leftOn : null,
    ...(min !== null ? { budgetMinPaise: min.toString() } : {}),
    ...(max !== null ? { budgetMaxPaise: max.toString() } : {}),
    ...(target ? { targetJoinDate: target } : {}),
    hiringManagerUserId: manager,
    recruiterUserId: recruiter,
    justification: why,
  });

  const problem = (s: Step): string | null => {
    if (s === 'budget') {
      if (!max || max <= 0n) return 'budgetRequired';
      if (min !== null && min > max) return 'budgetOrder';
      if (!target) return 'targetRequired';
    }
    if (s === 'why' && why.trim().length < 10) return 'whyShort';
    return null;
  };

  const save = async (): Promise<boolean> => {
    try {
      await update.mutateAsync({ id: draft.id, patch: patch() });
      void utils.hiring.requisitions.get.invalidate({ id: draft.id });
      return true;
    } catch {
      return false;
    }
  };
  const go = async (delta: 1 | -1) => {
    if (delta === 1) {
      setTouched(true);
      if (problem(step)) return;
      if (!(await save())) return;
    }
    setTouched(false);
    setDirection(delta);
    setIndex((i) => Math.min(STEPS.length - 1, Math.max(0, i + delta)));
  };
  const finish = async (send: boolean) => {
    if (send) {
      for (const s of STEPS) if (problem(s)) return setIndex(STEPS.indexOf(s));
    }
    if (!(await save())) return;
    if (send) {
      try {
        await submit.mutateAsync({ id: draft.id });
        toast({ title: t('sent'), tone: 'positive' });
      } catch {
        return;
      }
    } else {
      toast({ title: t('draftSaved'), tone: 'positive' });
    }
    void utils.hiring.invalidate();
    void utils.approvals.invalidate();
    router.push(`${SECTION_PATHS.requisitions}/${draft.id}`);
  };

  const err = (s: Step, ...keys: string[]) => {
    const p = problem(s);
    return touched && p && keys.includes(p) ? t(`errors.${p as 'whyShort'}`) : undefined;
  };
  const range = max
    ? `${formatMoney(min ?? 0n, { compact: true })} – ${formatMoney(max, { compact: true })}`
    : t('summary.notSet');

  return (
    <WizardPage
      header={{
        title: t('title'),
        subtitle: `${draft.number} · ${draft.title}`,
        back: { href: `${SECTION_PATHS.requisitions}/${draft.id}`, label: t('toRecord') },
      }}
      stepper={
        <Stepper
          label={t('steps.label')}
          current={index + 1}
          steps={[
            { id: 'seat', label: t('steps.seat') },
            ...STEPS.map((id) => ({ id, label: t(`steps.${id}`) })),
          ]}
          onStepClick={(i) => {
            if (i === 0) return;
            setDirection(i - 1 > index ? 1 : -1);
            setIndex(i - 1);
          }}
        />
      }
      stepKey={step}
      direction={direction}
      summary={
        <Card data-testid="wizard-summary">
          <CardHeader title={t('summary.title')} subtitle={t('summary.hint')} />
          <DescriptionList
            items={[
              { label: t('summary.seat'), value: draft.title },
              {
                label: t('summary.department'),
                value: lookups.department(draft.departmentId),
              },
              { label: t('summary.grade'), value: <GradePill grade={draft.gradeCode} /> },
              { label: t('summary.reason'), value: t(`reason.${reason}`) },
              { label: t('summary.budget'), value: <span className="num">{range}</span> },
              {
                label: t('summary.target'),
                value: target ? (
                  <span className="num">{formatDate(target)}</span>
                ) : (
                  t('summary.notSet')
                ),
              },
            ]}
          />
          <p className="mt-3 text-callout text-text-2">{t('summary.fromSeat')}</p>
        </Card>
      }
      footer={
        <>
          <Button
            variant="ghost"
            leading={<ArrowLeft />}
            disabled={index === 0}
            onClick={() => void go(-1)}
          >
            {t('back')}
          </Button>
          {step === 'review' ? (
            <span className="flex gap-2">
              <Button
                loading={update.isPending && !submit.isPending}
                onClick={() => void finish(false)}
              >
                {t('saveDraft')}
              </Button>
              <Button
                variant="primary"
                leading={<Send />}
                loading={submit.isPending}
                onClick={() => void finish(true)}
              >
                {t('send')}
              </Button>
            </span>
          ) : (
            <Button
              variant="primary"
              trailing={<ArrowRight />}
              loading={update.isPending}
              onClick={() => void go(1)}
            >
              {t('continue')}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-6">
        <div>
          <h2 className="text-title-2">{t(`${step}.title`)}</h2>
          <p className="mt-1 text-callout text-text-2">{t(`${step}.body`)}</p>
        </div>

        {step === 'reason' && (
          <>
            <RadioGroup
              variant="cards"
              value={reason}
              onValueChange={(v) => setReason(v as 'new_seat' | 'replacement')}
              disabled={!draft.positionId}
              aria-label={t('reason.title')}
              options={[
                {
                  value: 'new_seat',
                  label: t('reason.new_seat'),
                  description: t('reason.newHint'),
                },
                {
                  value: 'replacement',
                  label: t('reason.replacement'),
                  description: t('reason.replacementHint'),
                },
              ]}
            />
            {reason === 'replacement' && (
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('reason.replaces')} hint={t('reason.replacesHint')}>
                  <Input
                    value={draft.replaces?.name ?? t('reason.unknown')}
                    readOnly
                    aria-label={t('reason.replaces')}
                  />
                </Field>
                <Field label={t('reason.leftOn')} optionalLabel={t('optional')}>
                  <DatePicker value={leftOn} onValueChange={setLeftOn} />
                </Field>
              </div>
            )}
          </>
        )}

        {step === 'budget' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('budget.min')} hint={t('budget.hint')} optionalLabel={t('optional')}>
              <MoneyInput
                value={min}
                onValueChange={setMin}
                suffix={t('budget.perYear')}
                aria-label={t('budget.min')}
              />
            </Field>
            <Field
              label={t('budget.max')}
              required
              {...(err('budget', 'budgetRequired', 'budgetOrder')
                ? { error: err('budget', 'budgetRequired', 'budgetOrder')! }
                : {})}
            >
              <MoneyInput
                value={max}
                onValueChange={setMax}
                suffix={t('budget.perYear')}
                aria-label={t('budget.max')}
              />
            </Field>
            <Field
              label={t('budget.target')}
              required
              className="sm:col-span-2"
              {...(err('budget', 'targetRequired')
                ? { error: err('budget', 'targetRequired')! }
                : {})}
            >
              <DatePicker value={target} onValueChange={setTarget} min={today} />
            </Field>
            <p className="text-callout text-text-2 sm:col-span-2">{t('budget.bandNote')}</p>
          </div>
        )}

        {step === 'people' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('people.manager')} hint={t('people.managerHint')}>
              <Combobox
                value={manager}
                onValueChange={setManager}
                options={people}
                placeholder={t('choose')}
                searchPlaceholder={t('people.search')}
                emptyText={t('people.none')}
                aria-label={t('people.manager')}
              />
            </Field>
            <Field label={t('people.recruiter')} optionalLabel={t('optional')}>
              <Combobox
                value={recruiter}
                onValueChange={setRecruiter}
                options={people}
                placeholder={t('choose')}
                searchPlaceholder={t('people.search')}
                emptyText={t('people.none')}
                aria-label={t('people.recruiter')}
              />
            </Field>
          </div>
        )}

        {step === 'why' && (
          <Field
            label={t('why.label')}
            required
            hint={t('why.hint')}
            {...(err('why', 'whyShort') ? { error: err('why', 'whyShort')! } : {})}
          >
            <Textarea
              value={why}
              onChange={(e) => setWhy(e.target.value)}
              rows={7}
              maxLength={2000}
            />
          </Field>
        )}

        {step === 'review' && (
          <div className="flex flex-col gap-4">
            <DescriptionList
              columns={2}
              items={[
                { label: t('summary.seat'), value: draft.title },
                { label: t('summary.department'), value: lookups.department(draft.departmentId) },
                { label: t('summary.grade'), value: <GradePill grade={draft.gradeCode} /> },
                { label: t('summary.reason'), value: t(`reason.${reason}`) },
                { label: t('summary.budget'), value: <span className="num">{range}</span> },
                {
                  label: t('summary.target'),
                  value: target ? formatDate(target) : t('summary.notSet'),
                },
                {
                  label: t('people.manager'),
                  value: people.find((p) => p.value === manager)?.label ?? t('summary.notSet'),
                },
                {
                  label: t('people.recruiter'),
                  value: people.find((p) => p.value === recruiter)?.label ?? t('summary.notSet'),
                },
              ]}
            />
            <div>
              <h3 className="text-headline">{t('why.label')}</h3>
              <p className="mt-1 whitespace-pre-wrap text-body">{why || t('summary.notSet')}</p>
            </div>
            <Banner tone="info" title={t('review.approvalTitle')}>
              {t('review.approvalBody')}
            </Banner>
            {STEPS.some((s) => problem(s)) && (
              <Badge tone="warning">{t('review.incomplete')}</Badge>
            )}
          </div>
        )}
      </div>
    </WizardPage>
  );
}
