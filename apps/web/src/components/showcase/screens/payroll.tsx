'use client';

import {
  ApprovalTrail,
  Banner,
  Button,
  Card,
  CardHeader,
  CheckDraw,
  CountUp,
  Page,
  PageHeader,
  SolarBloom,
  Stepper,
  Tag,
  cn,
  formatMoney,
  useHoldToConfirm,
  usePreset,
  Stagger,
  Badge,
  AnimatePresence,
  m,
} from '@solarhr/ui';
import {
  ArrowDownRight,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  Download,
  Lock,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { payrollRun, variance } from '../data/payroll';

const money = (n: number | bigint) => formatMoney(BigInt(Math.round(Number(n))));
const reasonTint = {
  joiner: 4,
  increment: 2,
  arrears: 7,
  lop: 6,
  exit: 8,
  overtime: 3,
  bonus: 5,
} as const;

export function PayrollScreen() {
  const t = useTranslations('screens.payroll');
  const smooth = usePreset('smooth');
  const [step, setStep] = useState(1);
  const [dir, setDir] = useState(1);
  const [locked, setLocked] = useState(false);
  const steps = (['inputs', 'review', 'variance', 'approve', 'lock'] as const).map((id) => ({
    id,
    label: t(`steps.${id}`),
  }));
  const go = (n: number) => {
    setDir(n > step ? 1 : -1);
    setStep(n);
  };
  const hold = useHoldToConfirm(1200, () => setLocked(true), locked);
  const maxDelta = variance.reduce(
    (m, v) => ((v.delta < 0n ? -v.delta : v.delta) > m ? (v.delta < 0n ? -v.delta : v.delta) : m),
    0n,
  );
  const netChange = payrollRun.net - payrollRun.previousNet;
  const byFunction = [
    { key: 'projects' as const, net: 16_92_400_00n },
    { key: 'engineering' as const, net: 9_08_310_00n },
    { key: 'corporate' as const, net: 13_87_520_00n },
  ];

  const totals: { key: 'gross' | 'deductions' | 'net' | 'employerCost'; value: bigint }[] = [
    { key: 'gross', value: payrollRun.gross },
    { key: 'deductions', value: payrollRun.deductions },
    { key: 'net', value: payrollRun.net },
    { key: 'employerCost', value: payrollRun.employerCost },
  ];

  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle', { count: payrollRun.employees })}
        meta={
          <>
            <Badge tone={locked ? 'positive' : 'accent'}>
              {locked ? t('status.locked') : t('status.draft')}
            </Badge>
            <Tag>{t('payDate')}</Tag>
          </>
        }
        actions={<Button leading={<Download />}>{t('register')}</Button>}
      />
      <div className="mb-6">
        <Stepper
          label={t('stepsLabel')}
          steps={steps}
          current={locked ? 5 : step}
          onStepClick={(i) => !locked && go(i)}
        />
      </div>
      <section className="relative overflow-hidden rounded-hero border border-border bg-surface shadow-card">
        <SolarBloom show={locked} />
        <div className="relative min-h-[440px] p-5 md:p-8">
          <AnimatePresence mode="wait" initial={false} custom={dir}>
            <m.div
              key={locked ? 'done' : step}
              initial={{ opacity: 0, x: dir * 24 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: dir * -24 }}
              transition={smooth}
              className="flex flex-col gap-6"
            >
              {locked ? (
                <div className="flex flex-col items-center gap-3 py-12 text-center">
                  <CheckDraw size={88} label={t('locked.title')} />
                  <h2 className="text-title-1">{t('locked.title')}</h2>
                  <p className="max-w-md text-body text-text-2">
                    {t('locked.body', { amount: formatMoney(payrollRun.net) })}
                  </p>
                  <div className="mt-2 flex gap-2">
                    <Button leading={<Download />}>{t('locked.bankFile')}</Button>
                    <Button variant="primary">{t('locked.payslips')}</Button>
                  </div>
                </div>
              ) : step === 0 ? (
                <>
                  <h2 className="text-title-2">{t('inputs.title')}</h2>
                  <ul className="grid gap-3 sm:grid-cols-2">
                    {(['attendance', 'joiners', 'exits', 'lop', 'claims', 'tax'] as const).map(
                      (k) => (
                        <li
                          key={k}
                          className="flex items-center gap-3 rounded-card border border-border p-4"
                        >
                          <CheckCircle2 aria-hidden="true" className="size-5 text-positive" />
                          <span className="min-w-0 flex-1">
                            <span className="block text-body font-medium">{t(`inputs.${k}`)}</span>
                            <span className="block text-callout text-text-2">
                              {t(`inputs.${k}Hint`)}
                            </span>
                          </span>
                        </li>
                      ),
                    )}
                  </ul>
                  <Banner
                    tone="warning"
                    title={t('inputs.exceptions', { count: payrollRun.exceptions })}
                  >
                    {t('inputs.exceptionsBody')}
                  </Banner>
                </>
              ) : step === 1 ? (
                <>
                  <h2 className="text-title-2">{t('review.title')}</h2>
                  <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    {totals.map((x) => (
                      <div
                        key={x.key}
                        className={cn(
                          'rounded-card p-5',
                          x.key === 'net' ? 'bg-accent-soft' : 'bg-surface-2',
                        )}
                      >
                        <dt
                          className={cn(
                            'text-callout font-medium',
                            x.key === 'net' ? 'text-text' : 'text-text-2',
                          )}
                        >
                          {t(`review.${x.key}`)}
                        </dt>
                        <dd className="mt-2 text-title-1">
                          <CountUp value={x.value} format={money} />
                        </dd>
                      </div>
                    ))}
                  </dl>
                  <div className="rounded-card border border-border p-5">
                    <p className="mb-4 text-headline">{t('review.byFunction')}</p>
                    <ul className="flex flex-col gap-3">
                      {byFunction.map((f, i) => (
                        <li
                          key={f.key}
                          className="grid grid-cols-[140px_minmax(0,1fr)_auto] items-center gap-3"
                        >
                          <span className="truncate text-callout text-text-2">
                            {t(`review.fn.${f.key}`)}
                          </span>
                          <span
                            aria-hidden="true"
                            className="h-2 overflow-hidden rounded-full bg-surface-2"
                          >
                            <m.span
                              className="block h-full w-full origin-left rounded-full bg-accent"
                              initial={{ scaleX: 0 }}
                              animate={{ scaleX: Number((f.net * 1000n) / payrollRun.net) / 1000 }}
                              transition={{ ...smooth, delay: i * 0.04 }}
                            />
                          </span>
                          <span className="num w-28 text-right text-callout font-medium">
                            {formatMoney(f.net)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <p className="flex items-center gap-1.5 text-body text-text-2">
                    {netChange >= 0n ? (
                      <ArrowUpRight aria-hidden="true" className="size-4 text-warning" />
                    ) : (
                      <ArrowDownRight aria-hidden="true" className="size-4 text-positive" />
                    )}
                    {t('review.change', {
                      amount: formatMoney(netChange < 0n ? -netChange : netChange),
                      direction: netChange >= 0n ? t('review.up') : t('review.down'),
                    })}
                  </p>
                </>
              ) : step === 2 ? (
                <>
                  <div>
                    <h2 className="text-title-2">{t('variance.title')}</h2>
                    <p className="mt-1 text-body text-text-2">{t('variance.body')}</p>
                  </div>
                  <Stagger
                    as="ol"
                    className="flex flex-col divide-y divide-border rounded-card border border-border"
                  >
                    {variance.map((v, i) => {
                      const abs = v.delta < 0n ? -v.delta : v.delta;
                      const ratio = Number((abs * 1000n) / (maxDelta || 1n)) / 1000;
                      return (
                        <div
                          key={v.id}
                          className="grid grid-cols-[24px_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 sm:grid-cols-[24px_minmax(0,1.2fr)_minmax(0,1fr)_auto]"
                        >
                          <span className="num text-callout text-text-2">{i + 1}</span>
                          <span className="min-w-0">
                            <span className="block truncate text-body font-medium">{v.name}</span>
                            <span className="flex items-center gap-2 text-callout text-text-2">
                              <span className="truncate">{v.title}</span>
                              <Tag tint={reasonTint[v.reason]}>{t(`reasons.${v.reason}`)}</Tag>
                            </span>
                          </span>
                          <span
                            className="hidden h-2 overflow-hidden rounded-full bg-surface-2 sm:block"
                            aria-hidden="true"
                          >
                            <m.span
                              className={cn(
                                'block h-full w-full origin-left rounded-full',
                                v.delta < 0n ? 'bg-text-3' : 'bg-accent',
                              )}
                              initial={{ scaleX: 0 }}
                              animate={{ scaleX: ratio }}
                              transition={{ ...smooth, delay: i * 0.03 }}
                            />
                          </span>
                          <span
                            className={cn(
                              'num text-right text-body font-semibold',
                              v.delta < 0n ? 'text-text-2' : 'text-text',
                            )}
                          >
                            {v.delta < 0n ? '−' : '+'}
                            {formatMoney(abs)}
                          </span>
                        </div>
                      );
                    })}
                  </Stagger>
                </>
              ) : step === 3 ? (
                <>
                  <h2 className="text-title-2">{t('approve.title')}</h2>
                  <Card>
                    <CardHeader title={t('approve.trail')} />
                    <ApprovalTrail
                      label={t('approve.trail')}
                      steps={[
                        {
                          id: 'a',
                          approver: 'Tanvi Deshpande',
                          role: t('approve.r1'),
                          state: 'approved',
                          stateLabel: t('approve.prepared'),
                          time: t('approve.t1'),
                        },
                        {
                          id: 'b',
                          approver: 'Rohan Kulkarni',
                          role: t('approve.r2'),
                          state: 'approved',
                          stateLabel: t('approve.approved'),
                          time: t('approve.t2'),
                          comment: t('approve.c2'),
                        },
                        {
                          id: 'c',
                          approver: 'Ishita Rao',
                          role: t('approve.r3'),
                          state: 'pending',
                          stateLabel: t('approve.you'),
                        },
                      ]}
                    />
                  </Card>
                  <p className="text-callout text-text-2">{t('approve.rule')}</p>
                </>
              ) : (
                <div className="flex flex-col items-center gap-6 py-6 text-center">
                  <span className="grid size-16 place-items-center rounded-full bg-surface-2">
                    <Lock aria-hidden="true" className="size-7 text-text-2" />
                  </span>
                  <div>
                    <h2 className="text-title-1">{t('lock.title')}</h2>
                    <p className="mx-auto mt-2 max-w-md text-body text-text-2">
                      {t('lock.body', {
                        amount: formatMoney(payrollRun.net),
                        count: payrollRun.employees,
                      })}
                    </p>
                  </div>
                  <button
                    type="button"
                    onPointerDown={hold.start}
                    onPointerUp={hold.cancel}
                    onPointerLeave={hold.cancel}
                    onKeyDown={(e) =>
                      (e.key === ' ' || e.key === 'Enter') &&
                      !e.repeat &&
                      (e.preventDefault(), hold.start())
                    }
                    onKeyUp={(e) => (e.key === ' ' || e.key === 'Enter') && hold.cancel()}
                    aria-describedby="hold-hint"
                    className="relative h-16 w-full max-w-sm select-none overflow-hidden rounded-sheet bg-text text-headline text-bg shadow-card transition-transform active:scale-[0.98]"
                  >
                    <m.span
                      aria-hidden="true"
                      className="absolute inset-0 origin-left bg-accent-fill"
                      style={{ scaleX: hold.progress }}
                    />
                    <span className="relative inline-flex items-center gap-2">
                      <Lock aria-hidden="true" className="size-5" />{' '}
                      {hold.holding ? t('lock.holding') : t('lock.hold')}
                    </span>
                  </button>
                  <p id="hold-hint" className="text-callout text-text-2">
                    {t('lock.hint')}
                  </p>
                </div>
              )}
            </m.div>
          </AnimatePresence>
        </div>
        {!locked && (
          <footer className="flex items-center justify-between gap-2 border-t border-border px-5 py-4 md:px-8">
            <Button
              variant="ghost"
              leading={<ArrowLeft />}
              disabled={step === 0}
              onClick={() => go(step - 1)}
            >
              {t('back')}
            </Button>
            {step < 4 && (
              <Button variant="primary" trailing={<ArrowRight />} onClick={() => go(step + 1)}>
                {step === 3 ? t('approve.action') : t('continue')}
              </Button>
            )}
          </footer>
        )}
      </section>
    </Page>
  );
}
