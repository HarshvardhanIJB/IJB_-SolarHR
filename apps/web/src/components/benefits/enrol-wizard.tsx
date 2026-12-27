'use client';

import {
  Banner,
  Button,
  Card,
  Checkbox,
  Chip,
  DatePicker,
  EmptyState,
  Field,
  Input,
  Select,
  Skeleton,
  Stepper,
  WizardPage,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { DEPENDANT_CLASSES, type DependantClass } from '@solarhr/module-benefits/client';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useOrgToday } from '../org-today';
import { dayText, useBenefitError, useMoney, type MyOverview } from './hooks';
import { ProofUpload } from './proof-upload';

const STEPS = ['who', 'share', 'confirm'] as const;

/** Enrol in one policy (or change who it covers): who, what it costs, confirm. */
export function EnrolWizard({ policyId }: { policyId: string }) {
  const t = useTranslations('benefits.wizard');
  const overview = trpc.benefits.mine.overview.useQuery(undefined, { retry: false });

  if (overview.isLoadingError) {
    return (
      <div className="p-6">
        <LoadError query={overview} />
      </div>
    );
  }
  if (!overview.data) return <Skeleton className="m-6 h-96" rounded="card" />;
  // The bare address (no policy named) opens the window that is waiting for the person.
  const policy = overview.data.policies.find((p) =>
    policyId ? p.id === policyId : p.window && p.enrolment?.status !== 'pending',
  );
  if (!policy || !policy.window) {
    return (
      <div className="p-6">
        <EmptyState
          illustration="documents"
          title={t('closedTitle')}
          description={t('closedText')}
          action={
            <Link href="/staff/me/benefits" className="text-callout text-accent-ink underline">
              {t('back')}
            </Link>
          }
        />
      </div>
    );
  }
  return <Steps overview={overview.data} policy={policy} />;
}

function Steps({
  overview,
  policy,
}: {
  overview: MyOverview;
  policy: MyOverview['policies'][number];
}) {
  const t = useTranslations('benefits.wizard');
  const relation = useTranslations('benefits.memberClass');
  const problemText = useTranslations('benefits.cover');
  const money = useMoney();
  const errorText = useBenefitError();
  const utils = trpc.useUtils();
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [direction, setDirection] = useState<1 | -1>(1);
  // Those already covered start ticked: a change starts from what is there.
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const coveredNames = new Set(policy.covered.map((m) => m.fullName));
  const selected =
    chosen ?? overview.dependants.filter((d) => coveredNames.has(d.fullName)).map((d) => d.id);
  const preview = trpc.benefits.mine.preview.useQuery(
    { policyId: policy.id, dependantIds: selected },
    { retry: false },
  );
  const submit = trpc.benefits.mine.submit.useMutation({
    onSuccess: () => {
      toast({ title: t('sent'), tone: 'positive' });
      void utils.benefits.invalidate();
      void utils.approvals.invalidate();
      router.push('/staff/me/benefits');
    },
    onError: (e) => setError(errorText(e)),
  });

  const go = (to: number) => {
    setDirection(to > step ? 1 : -1);
    setError(null);
    setStep(to);
  };
  const p = preview.data;
  const problems = p?.problems ?? [];
  const stopped = problems.length > 0 || p?.esi === 'covered';
  // What keeps the step's main button off, said in words under the step.
  const why =
    problems.length > 0 ? t('need.problems') : p?.esi === 'covered' ? t('need.esi') : null;
  const describedBy = why ? 'why-blocked' : undefined;
  const nameOf = (dependantId: string | null) =>
    p?.lines.find((l) => l.dependantId === dependantId)?.fullName ??
    overview.dependants.find((d) => d.id === dependantId)?.fullName ??
    t('you');
  const toggle = (id: string, on: boolean) =>
    setChosen(on ? [...selected, id] : selected.filter((x) => x !== id));

  const problemBanners = problems.map((x) => (
    <Banner
      key={`${x.dependantId}-${x.problem}`}
      tone="negative"
      title={`${nameOf(x.dependantId)}: ${problemText(x.problem)}`}
    />
  ));

  const shareSummary = (
    <Card className="flex flex-col gap-2" data-testid="share-summary">
      <p className="text-caption text-text-2">{t('youPay')}</p>
      <p className="num text-title-1" data-testid="monthly-share">
        {p ? money(p.monthlyEmployeePaise) : '—'}
      </p>
      <p className="text-caption text-text-2">{t('aMonth')}</p>
      <p className="num text-callout" data-testid="annual-share">
        {p ? t('aYear', { amount: money(p.annualEmployeePaise) }) : ''}
      </p>
      {p && BigInt(p.previousEmployeePaise) > 0n && (
        <p className="text-caption text-text-2">
          {t('before', { amount: money(p.previousEmployeePaise) })}
        </p>
      )}
      {p && (
        <p className="text-caption text-text-2">{t('from', { date: dayText(p.effectiveFrom) })}</p>
      )}
    </Card>
  );

  return (
    <WizardPage
      header={{
        title: policy.name,
        subtitle: t('subtitle'),
        back: { href: '/staff/me/benefits', label: t('back') },
      }}
      stepper={
        <Stepper
          label={t('steps')}
          current={step}
          onStepClick={go}
          steps={STEPS.map((id) => ({ id, label: t(`step.${id}`) }))}
        />
      }
      stepKey={STEPS[step]!}
      direction={direction}
      summary={shareSummary}
      footer={
        <>
          {step > 0 ? <Button onClick={() => go(step - 1)}>{t('previous')}</Button> : <span />}
          {step < STEPS.length - 1 ? (
            <Button
              variant="primary"
              onClick={() => go(step + 1)}
              disabled={!p || stopped}
              aria-describedby={describedBy}
              data-testid="wizard-next"
            >
              {t('next')}
            </Button>
          ) : (
            <Button
              variant="primary"
              loading={submit.isPending}
              disabled={!p || stopped}
              aria-describedby={describedBy}
              onClick={() => submit.mutate({ policyId: policy.id, dependantIds: selected })}
              data-testid="wizard-submit"
            >
              {t('submit')}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {preview.isError && <Banner tone="negative" title={errorText(preview.error)} />}
        {p?.esi === 'unknown' && <Banner tone="warning" title={t('esiUnknown')} />}
        {p?.esi === 'failed' && <Banner tone="warning" title={t('esiFailed')} />}
        {p?.esi === 'covered' && <Banner tone="negative" title={t('esiCovered')} />}
        {step === 0 && (
          <>
            <h2 className="text-headline">{t('whoTitle')}</h2>
            <p className="text-callout text-text-2">{t('whoText')}</p>
            <Checkbox checked disabled label={t('you')} description={relation('self')} />
            {overview.dependants.map((d) => (
              <Checkbox
                key={d.id}
                checked={selected.includes(d.id)}
                onCheckedChange={(on) => toggle(d.id, on === true)}
                label={d.fullName}
                description={`${relation(d.relationship)} · ${t('born', { date: dayText(d.dateOfBirth) })}`}
                data-testid="dependant-check"
              />
            ))}
            {problemBanners}
            {adding ? (
              <AddDependant
                suggestions={overview.suggestions}
                onDone={(id) => {
                  setAdding(false);
                  if (id) setChosen([...selected, id]);
                }}
              />
            ) : (
              <div>
                <Button onClick={() => setAdding(true)} data-testid="add-dependant">
                  {t('addPerson')}
                </Button>
              </div>
            )}
          </>
        )}
        {step > 0 && (
          <>
            <h2 className="text-headline">{t(step === 1 ? 'shareTitle' : 'confirmTitle')}</h2>
            <ul className="flex flex-col gap-2">
              {p?.lines.map((line) => (
                <li
                  key={line.dependantId ?? 'self'}
                  className="flex flex-wrap items-start justify-between gap-2 rounded-card border border-border px-3 py-2"
                  data-testid="share-line"
                >
                  <span className="min-w-0">
                    <span className="block text-callout">{line.fullName}</span>
                    <span className="block text-caption text-text-2">
                      {relation(line.memberClass)} ·{' '}
                      {t('insured', { amount: money(line.sumInsuredPaise) })}
                    </span>
                  </span>
                  <span className="num text-callout">
                    {t('aYear', { amount: money(line.employeePaise) })}
                  </span>
                </li>
              ))}
            </ul>
            {problemBanners}
            {step === 2 && p && (
              <Banner
                tone="info"
                title={t('confirmNote', {
                  month: money(p.monthlyEmployeePaise),
                  date: dayText(p.effectiveFrom),
                })}
              />
            )}
          </>
        )}
        {error && <Banner tone="negative" title={error} />}
        {why && (
          <p id="why-blocked" className="text-callout text-text-2" data-testid="why-blocked">
            {why}
          </p>
        )}
      </div>
    </WizardPage>
  );
}

function AddDependant({
  suggestions,
  onDone,
}: {
  suggestions: MyOverview['suggestions'];
  onDone: (id: string | null) => void;
}) {
  const t = useTranslations('benefits.dependant');
  const tc = useTranslations('benefits.common');
  const relationName = useTranslations('benefits.memberClass');
  const errorText = useBenefitError();
  const utils = trpc.useUtils();
  const today = useOrgToday();
  const [familyMemberId, setFamilyMemberId] = useState<string | null>(null);
  const [relationship, setRelationship] = useState('');
  const [name, setName] = useState('');
  const [born, setBorn] = useState<string | null>(null);
  const [proof, setProof] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const add = trpc.benefits.mine.addDependant.useMutation({
    onSuccess: async (r) => {
      await utils.benefits.mine.overview.invalidate();
      onDone(r.id);
    },
    onError: (e) => setError(errorText(e)),
  });

  const save = () => {
    setError(null);
    if (!relationship || name.trim().length < 2 || !born || !proof) {
      setError(t('incomplete'));
      return;
    }
    add.mutate({
      relationship: relationship as DependantClass,
      fullName: name.trim(),
      dateOfBirth: born,
      proofDocumentId: proof,
      familyMemberId,
    });
  };

  return (
    <Card className="flex flex-col gap-4" data-testid="dependant-form">
      {suggestions.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <p className="text-caption text-text-2">{t('fromFamily')}</p>
          <div className="flex flex-wrap gap-2">
            {suggestions.map((s) => (
              <Chip
                key={s.familyMemberId}
                selected={familyMemberId === s.familyMemberId}
                onSelectedChange={() => {
                  setFamilyMemberId(s.familyMemberId);
                  setRelationship(s.relationship);
                  setName(s.fullName);
                  setBorn(s.dateOfBirth);
                }}
              >
                {s.fullName}
              </Chip>
            ))}
          </div>
        </div>
      )}
      <Field label={t('relationship')} required>
        <Select
          value={relationship}
          onValueChange={setRelationship}
          options={DEPENDANT_CLASSES.map((c) => ({ value: c, label: relationName(c) }))}
          placeholder={t('pick')}
          aria-label={t('relationship')}
        />
      </Field>
      <Field label={t('name')} required>
        <Input
          value={name}
          maxLength={120}
          onChange={(e) => setName(e.target.value)}
          aria-label={t('name')}
          data-testid="dependant-name"
        />
      </Field>
      <Field label={t('born')} required>
        <DatePicker
          value={born}
          onValueChange={setBorn}
          max={today}
          openOn={`${Number(today.slice(0, 4)) - 30}-01-01`}
          aria-label={t('born')}
        />
      </Field>
      <ProofUpload value={proof} onUploaded={setProof} label={t('proof')} />
      {error && <Banner tone="negative" title={error} />}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={() => onDone(null)}>{tc('cancel')}</Button>
        <Button
          variant="primary"
          loading={add.isPending}
          onClick={save}
          data-testid="dependant-save"
        >
          {t('add')}
        </Button>
      </div>
    </Card>
  );
}
