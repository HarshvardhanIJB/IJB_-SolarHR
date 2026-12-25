'use client';

import {
  Banner,
  Button,
  Card,
  Checkbox,
  Field,
  Input,
  MoneyInput,
  MonthPicker,
  Page,
  PageSkeleton,
  RadioGroup,
  Select,
  Stepper,
  Switch,
  WizardPage,
  toast,
} from '@solarhr/ui';
import { ArrowLeft, ArrowRight, Check, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useRef, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useMoney } from '../loans/hooks';
import { RegimeComparison } from './comparison';
import { cityName, monthLabel, useTaxError, type MyTax, type Regime } from './hooks';

/*
 * Declaring, one decision per step, saved as a draft at each step so leaving loses nothing: the
 * regime, the deductions the year's rules know, rent, a home loan and an earlier employer, then a
 * review with what the declaration does to the monthly tax, and the submit.
 */

const STEPS = ['regime', 'investments', 'rent', 'other', 'review'] as const;

interface RentLine {
  key: number;
  from: string | null;
  to: string | null;
  city: string;
  monthly: bigint | null;
  landlordName: string;
  /** Typed now; empty keeps the one on file. */
  landlordPan: string;
  panOnFile: string | null;
}

interface Form {
  regime: Regime | null;
  claims: Record<string, bigint | null>;
  rent: RentLine[];
  homeLoan: bigint | null;
  hadPrevious: boolean;
  previous: {
    name: string;
    income: bigint | null;
    taxDeducted: bigint | null;
    exemptions: bigint | null;
    professionalTax: bigint | null;
  };
  parentsSenior: boolean;
}

const big = (value: string | null | undefined): bigint | null => (value ? BigInt(value) : null);

function formOf(data: MyTax): Form {
  const source = data.draft?.data ?? data.inForce?.data ?? null;
  const previous = source?.previousEmployer ?? null;
  return {
    regime: data.draft ? data.draft.regime : data.regime.inForce,
    claims: Object.fromEntries(
      Object.entries(source?.claims ?? {}).map(([k, v]) => [k, BigInt(v)]),
    ),
    rent: (source?.rent ?? []).map((line, i) => ({
      key: i,
      from: line.from.slice(0, 7),
      to: line.to.slice(0, 7),
      city: line.city,
      monthly: BigInt(line.monthlyRent),
      landlordName: line.landlordName ?? '',
      landlordPan: '',
      panOnFile: line.landlordPanMasked,
    })),
    homeLoan: big(source?.homeLoanInterest),
    hadPrevious: previous !== null,
    previous: {
      name: previous?.name ?? '',
      income: big(previous?.income),
      taxDeducted: big(previous?.taxDeducted),
      exemptions: big(previous?.exemptions),
      professionalTax: big(previous?.professionalTax),
    },
    parentsSenior: source?.parentsSenior ?? false,
  };
}

const rentComplete = (line: RentLine) =>
  line.from !== null && line.to !== null && line.monthly !== null && line.monthly > 0n;

/** The first step with a part half filled in: nothing typed is ever left out without saying. */
function unfinishedStep(form: Form): number | null {
  if (!form.rent.every(rentComplete)) return STEPS.indexOf('rent');
  if (form.hadPrevious && !form.previous.name.trim()) return STEPS.indexOf('other');
  return null;
}

const lastDay = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};

const text = (value: bigint | null) => (value === null ? '0' : value.toString());

/** The form as the server takes it: whole months, amounts as text paise, empty lines left out. */
function dataOf(form: Form) {
  return {
    claims: Object.fromEntries(
      Object.entries(form.claims)
        .filter(([, v]) => v !== null && v > 0n)
        .map(([k, v]) => [k, v!.toString()]),
    ),
    rent: form.rent.filter(rentComplete).map((l) => ({
      from: `${l.from}-01`,
      to: lastDay(l.to!),
      city: l.city,
      monthlyRent: l.monthly!.toString(),
      landlordName: l.landlordName.trim(),
      ...(l.landlordPan.trim() ? { landlordPan: l.landlordPan.trim().toUpperCase() } : {}),
    })),
    ...(form.homeLoan !== null && form.homeLoan > 0n
      ? { homeLoanInterest: form.homeLoan.toString() }
      : {}),
    ...(form.hadPrevious
      ? {
          previousEmployer: {
            name: form.previous.name.trim(),
            income: text(form.previous.income),
            taxDeducted: text(form.previous.taxDeducted),
            exemptions: text(form.previous.exemptions),
            professionalTax: text(form.previous.professionalTax),
          },
        }
      : {}),
    parentsSenior: form.parentsSenior,
  };
}

export function DeclareWizard() {
  const t = useTranslations('taxDeclarations.wizard');
  const tm = useTranslations('taxDeclarations.mine');
  const year = useSearchParams().get('year');
  const fail = useTaxError();
  const query = trpc.taxDeclarations.mine.useQuery(year ? { taxYear: year } : undefined, {
    retry: false,
    // The form is filled once from what is saved; a refetch must not overwrite typing.
    staleTime: Infinity,
    gcTime: 0,
  });
  if (query.isLoading) return <PageSkeleton kind="record" label={tm('loading')} />;
  if (query.isLoadingError)
    return (
      <Page>
        <LoadError query={query} title={fail(query.error)} />
      </Page>
    );
  if (!query.data)
    return (
      <Page>
        <Banner tone="info" title={tm('noRules')} />
      </Page>
    );
  return <Steps data={query.data} title={t('title')} />;
}

function Steps({ data, title }: { data: MyTax; title: string }) {
  const t = useTranslations('taxDeclarations.wizard');
  const tm = useTranslations('taxDeclarations.mine');
  const tr = useTranslations('taxDeclarations.regime');
  const tc = useTranslations('taxDeclarations');
  const th = useTranslations('taxDeclarations.heads');
  const hint = useTranslations('taxDeclarations.headHints');
  const router = useRouter();
  const money = useMoney();
  const fail = useTaxError();
  const utils = trpc.useUtils();
  const [form, setForm] = useState(() => formOf(data));
  const [step, setStep] = useState(0);
  const [direction, setDirection] = useState<1 | -1>(1);
  // Set once saving was tried with a part unfinished: its fields then say what is missing.
  const [missing, setMissing] = useState(false);
  const save = trpc.taxDeclarations.saveDraft.useMutation();
  const submit = trpc.taxDeclarations.submit.useMutation();

  const effective: Regime = form.regime ?? data.rules.defaultRegime;
  const set = <K extends keyof Form>(key: K, value: Form[K]) =>
    setForm((f) => ({ ...f, [key]: value }));
  const setLine = (key: number, change: Partial<RentLine>) =>
    setForm((f) => ({
      ...f,
      rent: f.rent.map((l) => (l.key === key ? { ...l, ...change } : l)),
    }));
  const failed = (error: unknown) => toast({ title: fail(error), tone: 'negative' });

  // A new step starts at the top, with focus on its heading: otherwise the page stays where the last
  // button was, part-way down the step. Done as the heading mounts, and only after a move.
  const moved = useRef(false);
  const arrive = useCallback((heading: HTMLHeadingElement | null) => {
    if (!heading || !moved.current) return;
    moved.current = false;
    window.scrollTo({ top: 0 });
    heading.focus({ preventScroll: true });
  }, []);
  const go = (to: number) => {
    moved.current = to !== step;
    setDirection(to > step ? 1 : -1);
    setStep(to);
  };
  const saveThen = (next: () => void) => {
    const unfinished = unfinishedStep(form);
    // A step not reached yet is filled in when it comes; one behind or here is finished first.
    if (unfinished !== null && unfinished <= step) {
      setMissing(true);
      go(unfinished);
      toast({ title: t('unfinished'), tone: 'negative' });
      return;
    }
    save.mutate(
      { taxYear: data.year.label, regime: form.regime, data: dataOf(form) },
      {
        onSuccess: () => {
          void utils.taxDeclarations.compare.invalidate();
          next();
        },
        onError: failed,
      },
    );
  };
  const send = () =>
    saveThen(() =>
      submit.mutate(
        { taxYear: data.year.label },
        {
          onSuccess: () => {
            toast({ title: t('submitted'), tone: 'positive' });
            void utils.taxDeclarations.invalidate();
            router.push(`/staff/me/tax?year=${data.year.label}`);
          },
          onError: failed,
        },
      ),
    );

  const locked = data.regime.locked;
  const deductions =
    Object.values(form.claims).reduce<bigint>((s, v) => s + (v ?? 0n), 0n) + (form.homeLoan ?? 0n);
  const months = (l: RentLine) => {
    if (!l.from || !l.to || l.to < l.from) return 0n;
    const n = (v: string) => Number(v.slice(0, 4)) * 12 + Number(v.slice(5, 7));
    return BigInt(n(l.to) - n(l.from) + 1);
  };
  const rentTotal = form.rent.reduce((s, l) => s + (l.monthly ?? 0n) * months(l), 0n);
  const panAbove = data.rules.landlordPanAbove;
  const panNeeded = panAbove !== null && rentTotal > BigInt(panAbove);
  const firstMonth = data.year.start.slice(0, 7);
  const lastMonth = data.year.end.slice(0, 7);
  const cities = [...data.rules.cities, 'other'];
  const heads = data.rules.heads;

  return (
    <WizardPage
      header={{
        title,
        subtitle: t('subtitle', { year: data.year.label }),
        back: { href: `/staff/me/tax?year=${data.year.label}`, label: tm('title') },
      }}
      stepper={
        <Stepper
          label={t('stepper')}
          steps={STEPS.map((id) => ({ id, label: t(`step.${id}`) }))}
          current={step}
          onStepClick={go}
        />
      }
      stepKey={STEPS[step]!}
      direction={direction}
      summary={
        <Card padding="md" data-testid="declare-summary">
          <h2 className="text-headline">{t('summary')}</h2>
          <dl className="mt-3 flex flex-col gap-2 text-callout">
            <div className="flex justify-between gap-3">
              <dt className="text-text-2">{t('reviewRegime')}</dt>
              <dd>{tr(effective)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-text-2">{t('summaryDeductions')}</dt>
              <dd className="num" data-testid="summary-deductions">
                {money(deductions)}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-text-2">{t('summaryRent')}</dt>
              <dd className="num" data-testid="summary-rent">
                {money(rentTotal)}
              </dd>
            </div>
            {form.hadPrevious && (
              <div className="flex justify-between gap-3">
                <dt className="text-text-2">{t('summaryPrevious')}</dt>
                <dd className="num">{money(form.previous.income ?? 0n)}</dd>
              </div>
            )}
          </dl>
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
          {step < STEPS.length - 1 ? (
            <Button
              variant="primary"
              trailing={<ArrowRight />}
              loading={save.isPending}
              onClick={() => saveThen(() => go(step + 1))}
            >
              {t('continue')}
            </Button>
          ) : (
            <Button
              variant="primary"
              leading={<Check />}
              loading={save.isPending || submit.isPending}
              onClick={send}
            >
              {t('submit')}
            </Button>
          )}
        </>
      }
    >
      {!data.declarationOpen && (
        <div className="mb-4">
          <Banner tone="info" title={t('windowClosed')} />
        </div>
      )}

      {step === 0 && (
        <div className="flex flex-col gap-4" data-testid="step-regime">
          <h2 ref={arrive} tabIndex={-1} className="text-title-3 outline-none">
            {t('regimeQuestion')}
          </h2>
          <RadioGroup
            aria-label={t('regimeQuestion')}
            variant="cards"
            value={effective}
            disabled={locked}
            onValueChange={(v) => set('regime', v as Regime)}
            options={[
              { value: 'new', label: tr('new'), description: t('regimeNew') },
              { value: 'old', label: tr('old'), description: t('regimeOld') },
            ]}
          />
          <p className="text-callout text-text-2">
            {locked
              ? t('regimeLocked')
              : data.rules.regimeChangeUntilMonth > 0
                ? t('regimeUntil', { month: data.rules.regimeChangeUntilMonth })
                : t('regimeOnce')}
          </p>
          <RegimeComparison taxYear={data.year.label} basis={data.draft ? 'draft' : 'submitted'} />
        </div>
      )}

      {step === 1 && (
        <div className="flex flex-col gap-4" data-testid="step-investments">
          <h2 ref={arrive} tabIndex={-1} className="text-title-3 outline-none">
            {t('investmentsTitle')}
          </h2>
          <p className="text-callout text-text-2">{t('investmentsText')}</p>
          {effective === 'new' && <Banner tone="info" title={t('newOnly')} />}
          <div className="grid gap-4 sm:grid-cols-2">
            {heads.map((head) => {
              const [limit, senior] = head.limits;
              const label = th.has(head.key as never) ? th(head.key as never) : head.key;
              return (
                <Field
                  key={head.key}
                  label={`${label} (${head.section})`}
                  optionalLabel={t('optional')}
                  hint={[
                    hint.has(head.key as never) ? hint(head.key as never) : '',
                    limit
                      ? senior
                        ? t('limitSenior', {
                            amount: money(limit.amount),
                            senior: money(senior.amount),
                          })
                        : t('limit', { amount: money(limit.amount) })
                      : '',
                    effective === 'new' && !head.allowedNew ? t('notAllowed') : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <MoneyInput
                    aria-label={label}
                    value={form.claims[head.key] ?? null}
                    onValueChange={(v) => set('claims', { ...form.claims, [head.key]: v })}
                  />
                </Field>
              );
            })}
          </div>
          <Checkbox
            label={t('parentsSenior')}
            checked={form.parentsSenior}
            onCheckedChange={(v) => set('parentsSenior', v === true)}
          />
        </div>
      )}

      {step === 2 && (
        <div className="flex flex-col gap-4" data-testid="step-rent">
          <h2 ref={arrive} tabIndex={-1} className="text-title-3 outline-none">
            {t('rentTitle')}
          </h2>
          <p className="text-callout text-text-2">{t('rentText')}</p>
          {form.rent.map((line) => (
            <Card key={line.key} padding="md" data-testid="rent-line">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  label={t('rentFrom')}
                  required
                  {...(missing && !line.from ? { error: t('needed') } : {})}
                >
                  <MonthPicker
                    aria-label={t('rentFrom')}
                    value={line.from}
                    min={firstMonth}
                    max={lastMonth}
                    today={data.today}
                    onValueChange={(v) => setLine(line.key, { from: v })}
                  />
                </Field>
                <Field
                  label={t('rentTo')}
                  required
                  {...(missing && !line.to ? { error: t('needed') } : {})}
                >
                  <MonthPicker
                    aria-label={t('rentTo')}
                    value={line.to}
                    min={line.from ?? firstMonth}
                    max={lastMonth}
                    today={data.today}
                    onValueChange={(v) => setLine(line.key, { to: v })}
                  />
                </Field>
                <Field label={t('rentCity')} required>
                  <Select
                    aria-label={t('rentCity')}
                    value={line.city}
                    onValueChange={(v) => setLine(line.key, { city: v })}
                    options={cities.map((c) => ({ value: c, label: cityName(tc as never, c) }))}
                  />
                </Field>
                <Field
                  label={t('rentMonthly')}
                  required
                  {...(missing && !(line.monthly && line.monthly > 0n)
                    ? { error: t('needed') }
                    : {})}
                >
                  <MoneyInput
                    aria-label={t('rentMonthly')}
                    value={line.monthly}
                    onValueChange={(v) => setLine(line.key, { monthly: v })}
                  />
                </Field>
                <Field label={t('landlordName')} optionalLabel={t('optional')}>
                  <Input
                    value={line.landlordName}
                    maxLength={120}
                    onChange={(e) => setLine(line.key, { landlordName: e.target.value })}
                  />
                </Field>
                <Field
                  label={t('landlordPan')}
                  required={panNeeded && !line.panOnFile}
                  {...(panNeeded ? {} : { optionalLabel: t('optional') })}
                  hint={[
                    line.panOnFile ? t('landlordPanKept', { masked: line.panOnFile }) : '',
                    data.rules.landlordPanAbove
                      ? t('landlordPanRule', { amount: money(data.rules.landlordPanAbove) })
                      : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <Input
                    value={line.landlordPan}
                    maxLength={10}
                    autoCapitalize="characters"
                    autoComplete="off"
                    onChange={(e) =>
                      setLine(line.key, { landlordPan: e.target.value.toUpperCase() })
                    }
                  />
                </Field>
              </div>
              <div className="mt-3">
                <Button
                  variant="ghost"
                  size="sm"
                  leading={<Trash2 />}
                  onClick={() =>
                    set(
                      'rent',
                      form.rent.filter((l) => l.key !== line.key),
                    )
                  }
                >
                  {t('removeRent')}
                </Button>
              </div>
            </Card>
          ))}
          <div>
            <Button
              leading={<Plus />}
              onClick={() =>
                set('rent', [
                  ...form.rent,
                  {
                    key: Math.max(0, ...form.rent.map((l) => l.key)) + 1,
                    from: firstMonth,
                    to: lastMonth,
                    city: 'other',
                    monthly: null,
                    landlordName: '',
                    landlordPan: '',
                    panOnFile: null,
                  },
                ])
              }
            >
              {t('addRent')}
            </Button>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="flex flex-col gap-5" data-testid="step-other">
          <h2 ref={arrive} tabIndex={-1} className="text-title-3 outline-none">
            {t('homeLoanTitle')}
          </h2>
          <Field
            label={t('homeLoanLabel')}
            optionalLabel={t('optional')}
            hint={[
              t('limit', { amount: money(data.rules.homeLoan.limit) }),
              effective === 'new' && !data.rules.homeLoan.allowedNew ? t('notAllowed') : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            <MoneyInput
              aria-label={t('homeLoanLabel')}
              value={form.homeLoan}
              onValueChange={(v) => set('homeLoan', v)}
            />
          </Field>
          <h2 className="text-title-3">{t('previousTitle')}</h2>
          <p className="text-callout text-text-2">{t('previousText')}</p>
          <Switch
            label={t('previousToggle')}
            checked={form.hadPrevious}
            onCheckedChange={(v) => set('hadPrevious', v)}
          />
          {form.hadPrevious && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={t('previousName')}
                required
                className="sm:col-span-2"
                {...(missing && !form.previous.name.trim() ? { error: t('needed') } : {})}
              >
                <Input
                  value={form.previous.name}
                  maxLength={120}
                  onChange={(e) => set('previous', { ...form.previous, name: e.target.value })}
                />
              </Field>
              {(
                [
                  ['income', 'previousIncome'],
                  ['taxDeducted', 'previousTax'],
                  ['exemptions', 'previousExemptions'],
                  ['professionalTax', 'previousPt'],
                ] as const
              ).map(([field, label]) => (
                <Field key={field} label={t(label)}>
                  <MoneyInput
                    aria-label={t(label)}
                    value={form.previous[field]}
                    onValueChange={(v) => set('previous', { ...form.previous, [field]: v })}
                  />
                </Field>
              ))}
            </div>
          )}
        </div>
      )}

      {step === 4 && (
        <div className="flex flex-col gap-4" data-testid="step-review">
          <h2 ref={arrive} tabIndex={-1} className="text-title-3 outline-none">
            {t('reviewTitle')}
          </h2>
          <ul className="flex flex-col gap-1 text-callout">
            {Object.entries(form.claims)
              .filter(([, v]) => v !== null && v > 0n)
              .map(([key, v]) => (
                <li key={key} className="flex justify-between gap-3">
                  <span className="text-text-2">
                    {th.has(key as never) ? th(key as never) : key}
                  </span>
                  <span className="num">{money(v)}</span>
                </li>
              ))}
            {form.rent
              .filter((l) => l.monthly && l.from && l.to)
              .map((l) => (
                <li key={l.key} className="flex justify-between gap-3">
                  <span className="text-text-2">
                    {tc('items.rent', {
                      from: monthLabel(l.from!),
                      to: monthLabel(l.to!),
                      city: cityName(tc as never, l.city),
                    })}
                  </span>
                  <span className="num">{tc('items.perMonth', { amount: money(l.monthly) })}</span>
                </li>
              ))}
            {form.homeLoan !== null && form.homeLoan > 0n && (
              <li className="flex justify-between gap-3">
                <span className="text-text-2">{tc('items.homeLoan')}</span>
                <span className="num">{money(form.homeLoan)}</span>
              </li>
            )}
            {deductions === 0n && rentTotal === 0n && <li>{t('reviewNothing')}</li>}
          </ul>
          <RegimeComparison taxYear={data.year.label} basis="draft" />
        </div>
      )}
    </WizardPage>
  );
}
