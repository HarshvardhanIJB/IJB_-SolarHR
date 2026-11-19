'use client';

import {
  Avatar,
  Button,
  Card,
  CheckDraw,
  CountUp,
  DatePicker,
  Dialog,
  DialogContent,
  DialogTrigger,
  Field,
  GradePill,
  MoneyInput,
  Page,
  PageHeader,
  PdfFrame,
  RadioGroup,
  SegmentedControl,
  SharedElement,
  Slider,
  SolarBloom,
  Stepper,
  formatDate,
  formatMoney,
  sharedName,
  toast,
  usePreset,
  type Paise,
  AnimatePresence,
  m,
} from '@solarhr/ui';
import { ArrowLeft, ArrowRight, Maximize2, Send } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { candidates } from '../data/hiring';
import { computeOffer, demoBands } from '../data/offer-demo';
import { TODAY, type Grade } from '../data/org';

const money = (n: number | bigint) => formatMoney(BigInt(Math.round(Number(n))));

export function OfferScreen() {
  const t = useTranslations('screens.offer');
  const params = useSearchParams();
  const c =
    candidates.find((x) => x.id === params.get('candidate')) ??
    candidates.find((x) => x.id === 'c02')!;
  const [step, setStep] = useState(0);
  const [dir, setDir] = useState(1);
  const [grade, setGrade] = useState<Grade>('L7');
  const band = demoBands[grade]!;
  const [fixed, setFixed] = useState<Paise>(26_00_000_00n);
  const [basicPct, setBasicPct] = useState(40);
  const [variablePct, setVariablePct] = useState(10);
  const [bonus, setBonus] = useState<Paise | null>(1_50_000_00n);
  const [joining, setJoining] = useState<string | null>('2026-12-01');
  const [probation, setProbation] = useState('6');
  const [sent, setSent] = useState(false);
  const smooth = usePreset('smooth');

  const clampFixed = (v: bigint) => (v < band.min ? band.min : v > band.max ? band.max : v);
  const o = useMemo(
    () =>
      computeOffer({
        fixed,
        basicBp: BigInt(basicPct * 100),
        variableBp: BigInt(variablePct * 100),
        joiningBonus: bonus ?? 0n,
      }),
    [fixed, basicPct, variablePct, bonus],
  );
  const bandPos = Number(((fixed - band.min) * 1000n) / (band.max - band.min || 1n)) / 10;

  const steps = (['role', 'pay', 'terms', 'review'] as const).map((id) => ({
    id,
    label: t(`steps.${id}`),
  }));
  const go = (n: number) => {
    setDir(n > step ? 1 : -1);
    setStep(n);
  };

  const totals = (
    <Card padding="lg" className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <SharedElement name={sharedName('candidate', c.id)}>
          <span className="inline-flex">
            <Avatar name={c.name} size="md" decorative />
          </span>
        </SharedElement>
        <div className="min-w-0">
          <p className="truncate text-headline">{c.name}</p>
          <p className="truncate text-callout text-text-2">
            {t('role')} · <GradePill grade={grade} />
          </p>
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-3" aria-live="polite">
        <div className="col-span-2">
          <dt className="text-callout text-text-2">{t('ctc')}</dt>
          <dd className="text-title-1">
            <CountUp value={o.ctc} format={money} fromZero={false} />
          </dd>
        </div>
        <div className="rounded-card bg-surface-2 p-3">
          <dt className="text-caption font-normal text-text-2">{t('inHand')}</dt>
          <dd className="text-headline">
            <CountUp value={o.inHand} format={money} fromZero={false} />
          </dd>
        </div>
        <div className="rounded-card bg-surface-2 p-3">
          <dt className="text-caption font-normal text-text-2">{t('employerCost')}</dt>
          <dd className="text-headline">
            <CountUp
              value={o.employerCost}
              format={(n) => formatMoney(BigInt(Math.round(Number(n))), { compact: true })}
              fromZero={false}
            />
          </dd>
        </div>
      </dl>
      <div>
        <div className="mb-1.5 flex justify-between text-caption font-normal text-text-2">
          <span className="num">{formatMoney(band.min, { compact: true })}</span>
          <span>{t('band', { grade })}</span>
          <span className="num">{formatMoney(band.max, { compact: true })}</span>
        </div>
        <div className="relative h-1.5 rounded-full bg-surface-3">
          <m.span
            aria-hidden="true"
            layout
            transition={smooth}
            style={{ left: `${bandPos}%` }}
            className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent ring-2 ring-surface"
          />
        </div>
      </div>
      <p className="text-caption font-normal text-text-2">{t('demoNote')}</p>
    </Card>
  );

  const letter = (
    <PdfFrame title={t('letterTitle')} printable={false} toolbar={false}>
      <article className="p-14 text-body">
        <p className="text-caption text-text-2">{t('letter.ref', { date: formatDate(TODAY) })}</p>
        <p className="mt-6">{t('letter.dear', { name: c.name.split(' ')[0] ?? c.name })}</p>
        <p className="mt-3">{t('letter.p1', { grade })}</p>
        <table className="mt-5 w-full text-callout">
          <tbody>
            {(
              [
                ['basic', o.basic],
                ['hra', o.hra],
                ['special', o.special],
                ['retirement', o.employerRetirement],
                ['gratuity', o.gratuity],
                ['variable', o.variable],
              ] as const
            ).map(([k, v]) => (
              <tr key={k} className="border-b border-border">
                <td className="py-1.5 text-text-2">{t(`letter.rows.${k}`)}</td>
                <td className="num py-1.5 text-right">{formatMoney(v)}</td>
              </tr>
            ))}
            <tr>
              <td className="pt-2 font-semibold">{t('letter.rows.total')}</td>
              <td className="num pt-2 text-right font-semibold">{formatMoney(o.ctc)}</td>
            </tr>
          </tbody>
        </table>
        {bonus ? <p className="mt-4">{t('letter.bonus', { amount: formatMoney(bonus) })}</p> : null}
        <p className="mt-4">
          {t('letter.p2', { date: joining ? formatDate(joining) : '—', months: probation })}
        </p>
        <div className="mt-10 h-px w-40 bg-border" />
        <p className="mt-2 text-callout text-text-2">Ishita Rao · {t('letter.sign')}</p>
      </article>
    </PdfFrame>
  );

  return (
    <Page>
      <PageHeader
        title={t('title', { name: c.name })}
        subtitle={t('subtitle')}
        size="medium"
        back={{ href: '/showcase/screens/pipeline', label: t('back') }}
      />
      <div className="mb-6">
        <Stepper
          label={t('stepsLabel')}
          steps={steps}
          current={Math.min(step, 3)}
          onStepClick={go}
        />
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_400px]">
        <section className="relative flex min-w-0 flex-col self-start overflow-hidden rounded-hero border border-border bg-surface shadow-card">
          <SolarBloom show={sent} />
          <div className="relative min-h-[420px] p-5 md:p-8">
            <AnimatePresence mode="popLayout" initial={false} custom={dir}>
              <m.div
                key={sent ? 'sent' : step}
                custom={dir}
                initial={{ opacity: 0, x: dir * 24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: dir * -24 }}
                transition={smooth}
                className="flex flex-col gap-6"
              >
                {sent ? (
                  <div className="flex flex-col items-center gap-3 py-12 text-center">
                    <CheckDraw size={80} label={t('sentTitle')} />
                    <h2 className="text-title-1">{t('sentTitle')}</h2>
                    <p className="max-w-sm text-body text-text-2">
                      {t('sentBody', { name: c.name })}
                    </p>
                  </div>
                ) : step === 0 ? (
                  <>
                    <h2 className="text-title-2">{t('q.role')}</h2>
                    <Field label={t('grade')}>
                      <SegmentedControl
                        aria-label={t('grade')}
                        value={grade}
                        onValueChange={(g) => {
                          setGrade(g);
                          const b = demoBands[g]!;
                          setFixed((f) => (f < b.min ? b.min : f > b.max ? b.max : f));
                        }}
                        options={(['L5', 'L6', 'L7', 'L8'] as const).map((g) => ({
                          value: g,
                          label: g,
                        }))}
                      />
                    </Field>
                    <RadioGroup
                      variant="cards"
                      className="sm:grid-cols-1"
                      defaultValue="pm2"
                      aria-label={t('position')}
                      options={[
                        { value: 'pm2', label: t('positionPm'), description: t('positionPmHint') },
                      ]}
                    />
                  </>
                ) : step === 1 ? (
                  <>
                    <h2 className="text-title-2">{t('q.pay')}</h2>
                    <Field
                      label={t('fixed')}
                      hint={t('fixedHint', {
                        min: formatMoney(band.min, { compact: true }),
                        max: formatMoney(band.max, { compact: true }),
                      })}
                    >
                      <MoneyInput
                        value={fixed}
                        onValueChange={(v) => v !== null && setFixed(clampFixed(v))}
                        suffix={t('perYear')}
                      />
                    </Field>
                    <Slider
                      value={[Number(((fixed - band.min) * 100n) / (band.max - band.min))]}
                      onValueChange={([v]) =>
                        setFixed(
                          rupees(
                            band.min + ((band.max - band.min) * BigInt(Math.round(v ?? 0))) / 100n,
                          ),
                        )
                      }
                      thumbLabels={[t('fixed')]}
                      formatValue={() => formatMoney(fixed)}
                    />
                    <div className="grid gap-6 sm:grid-cols-2">
                      <div className="flex flex-col gap-2">
                        <div className="flex justify-between text-callout">
                          <span>{t('basicShare')}</span>
                          <span className="num font-medium">{basicPct}%</span>
                        </div>
                        <Slider
                          value={[basicPct]}
                          onValueChange={([v]) => setBasicPct(v ?? 40)}
                          min={30}
                          max={50}
                          step={1}
                          thumbLabels={[t('basicShare')]}
                          formatValue={(v) => `${v}%`}
                        />
                      </div>
                      <div className="flex flex-col gap-2">
                        <div className="flex justify-between text-callout">
                          <span>{t('variableShare')}</span>
                          <span className="num font-medium">{variablePct}%</span>
                        </div>
                        <Slider
                          value={[variablePct]}
                          onValueChange={([v]) => setVariablePct(v ?? 10)}
                          min={0}
                          max={20}
                          step={1}
                          thumbLabels={[t('variableShare')]}
                          formatValue={(v) => `${v}%`}
                        />
                      </div>
                    </div>
                    <Field label={t('bonus')} optionalLabel={t('optional')}>
                      <MoneyInput value={bonus} onValueChange={setBonus} />
                    </Field>
                  </>
                ) : step === 2 ? (
                  <>
                    <h2 className="text-title-2">{t('q.terms')}</h2>
                    <Field label={t('joining')}>
                      <DatePicker
                        value={joining}
                        onValueChange={setJoining}
                        today={TODAY}
                        min={TODAY}
                      />
                    </Field>
                    <Field label={t('probation')}>
                      <SegmentedControl
                        aria-label={t('probation')}
                        value={probation}
                        onValueChange={setProbation}
                        options={['3', '6'].map((m) => ({
                          value: m,
                          label: t('months', { count: Number(m) }),
                        }))}
                      />
                    </Field>
                  </>
                ) : (
                  <>
                    <h2 className="text-title-2">{t('q.review')}</h2>
                    <ul className="flex flex-col divide-y divide-border rounded-card border border-border">
                      {(
                        [
                          ['grade', grade],
                          ['ctcLine', formatMoney(o.ctc)],
                          ['inHandLine', formatMoney(o.inHand)],
                          ['joiningLine', joining ? formatDate(joining) : '—'],
                          ['approvals', t('approvalsValue')],
                        ] as const
                      ).map(([k, v]) => (
                        <li key={k} className="flex items-center justify-between gap-3 px-4 py-3">
                          <span className="text-text-2">{t(k)}</span>
                          <span className="num font-medium">{v}</span>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </m.div>
            </AnimatePresence>
          </div>
          {!sent && (
            <footer className="flex items-center justify-between gap-2 border-t border-border px-5 py-4 md:px-8">
              <Button
                variant="ghost"
                leading={<ArrowLeft />}
                disabled={step === 0}
                onClick={() => go(step - 1)}
              >
                {t('backStep')}
              </Button>
              {step < 3 ? (
                <Button variant="primary" trailing={<ArrowRight />} onClick={() => go(step + 1)}>
                  {t('continue')}
                </Button>
              ) : (
                <Button
                  variant="primary"
                  leading={<Send />}
                  onClick={() => {
                    setSent(true);
                    toast({ title: t('sentToast') });
                  }}
                >
                  {t('send')}
                </Button>
              )}
            </footer>
          )}
        </section>
        <aside className="flex min-w-0 flex-col gap-6 lg:sticky lg:top-20 lg:self-start">
          {totals}
          <section aria-label={t('letterTitle')} className="min-w-0">
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="text-callout font-medium text-text-2">{t('preview')}</p>
              <Dialog>
                <DialogTrigger asChild>
                  <Button size="sm" variant="ghost" leading={<Maximize2 />}>
                    {t('openLetter')}
                  </Button>
                </DialogTrigger>
                <DialogContent title={t('letterTitle')} size="lg">
                  {letter}
                </DialogContent>
              </Dialog>
            </div>
            {letter}
          </section>
        </aside>
      </div>
    </Page>
  );
}

function rupees(p: bigint) {
  return (p / 100_000_00n) * 100_000_00n; // snap slider to ₹1,00,000 steps
}
