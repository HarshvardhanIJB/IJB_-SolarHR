'use client';

import {
  Badge,
  ScanBeam,
  Button,
  Card,
  CardHeader,
  CheckDraw,
  Field,
  FileUploader,
  Input,
  MoneyInput,
  Page,
  PageHeader,
  Select,
  Skeleton,
  cn,
  formatDate,
  formatMoney,
  toast,
  usePreset,
  type Paise,
  AnimatePresence,
  m,
} from '@solarhr/ui';
import { Camera, RotateCcw, ScanLine, Sparkles } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { extractedReceipt, recentExpenses } from '../data/expenses';

type Phase = 'capture' | 'reading' | 'review' | 'done';

function Receipt({ scanning }: { scanning: boolean }) {
  const t = useTranslations('screens.expenses.receipt');
  const r = extractedReceipt;
  return (
    <div className="sh-paper relative mx-auto w-[260px] overflow-hidden rounded-xs px-6 py-7 font-mono text-[11px] leading-[16px] shadow-popover">
      <p className="text-center text-[13px] font-semibold">{r.merchant}</p>
      <p className="text-center text-text-2">{t('address')}</p>
      <p className="mt-1 text-center text-text-2">GSTIN {r.gstin}</p>
      <div className="my-3 border-t border-dashed border-border-strong" />
      <p className="flex justify-between">
        <span>{t('date')}</span>
        <span>17/11/2026 13:42</span>
      </p>
      <p className="flex justify-between">
        <span>{t('bill')}</span>
        <span>#A-20931</span>
      </p>
      <div className="my-3 border-t border-dashed border-border-strong" />
      {(
        [
          ['thali', '4 × 320', '1,280.00'],
          ['lassi', '4 × 60', '240.00'],
          ['water', '4 × 40', '160.00'],
        ] as const
      ).map(([k, q, a]) => (
        <p key={k} className="flex justify-between gap-2">
          <span>
            {t(`items.${k}`)} {q}
          </span>
          <span>{a}</span>
        </p>
      ))}
      <div className="my-3 border-t border-dashed border-border-strong" />
      <p className="flex justify-between">
        <span>{t('tax')}</span>
        <span>88.81</span>
      </p>
      <p className="flex justify-between text-[13px] font-semibold">
        <span>{t('total')}</span>
        <span>₹1,865.00</span>
      </p>
      <p className="mt-4 text-center text-text-2">{t('thanks')}</p>
      <ScanBeam active={scanning} />
    </div>
  );
}

export function ExpensesScreen() {
  const t = useTranslations('screens.expenses');
  const smooth = usePreset('smooth');
  const [phase, setPhase] = useState<Phase>('capture');
  const [filled, setFilled] = useState(0);
  const [amount, setAmount] = useState<Paise | null>(null);
  const [merchant, setMerchant] = useState('');
  const [category, setCategory] = useState('');
  const [list, setList] = useState(recentExpenses);
  const r = extractedReceipt;

  const begin = () => {
    setPhase('reading');
    setFilled(0);
  };
  useEffect(() => {
    if (phase !== 'reading') return;
    const id = setTimeout(() => setPhase('review'), 1300);
    return () => clearTimeout(id);
  }, [phase]);
  useEffect(() => {
    if (phase !== 'review') return;
    if (filled === 0) {
      setMerchant(r.merchant);
      setAmount(r.amount);
      setCategory(r.category);
    }
    if (filled >= 5) return;
    const id = setTimeout(() => setFilled((f) => f + 1), 140);
    return () => clearTimeout(id);
  }, [phase, filled, r]);

  const fieldMotion = (i: number) => ({
    initial: { opacity: 0, y: 10, scale: 0.98 },
    animate: filled > i ? { opacity: 1, y: 0, scale: 1 } : { opacity: 0, y: 10, scale: 0.98 },
    transition: smooth,
  });

  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card
          padding="lg"
          className="relative flex min-h-[520px] flex-col items-center justify-center overflow-hidden bg-surface-2"
        >
          <AnimatePresence mode="wait">
            {phase === 'capture' ? (
              <m.div
                key="cap"
                className="flex w-full max-w-sm flex-col gap-4"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, scale: 0.96 }}
                transition={smooth}
              >
                <FileUploader
                  camera
                  accept="image/*,application/pdf"
                  title={t('drop')}
                  hint={t('dropHint')}
                  onFiles={begin}
                />
                <Button
                  variant="link"
                  leading={<Sparkles />}
                  onClick={begin}
                  className="self-center"
                >
                  {t('sample')}
                </Button>
              </m.div>
            ) : (
              <m.div
                key="rec"
                initial={{ opacity: 0, y: 24, rotate: -2 }}
                animate={{ opacity: 1, y: 0, rotate: 0 }}
                transition={smooth}
                className="flex flex-col items-center gap-4"
              >
                <Receipt scanning={phase === 'reading'} />
                <p className="flex items-center gap-2 text-callout text-text-2" aria-live="polite">
                  {phase === 'reading' ? (
                    <>
                      <ScanLine aria-hidden="true" className="size-4 text-accent" />
                      {t('reading')}
                    </>
                  ) : (
                    <>
                      <Sparkles aria-hidden="true" className="size-4 text-accent" />
                      {t('extracted')}
                    </>
                  )}
                </p>
                {phase !== 'done' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    leading={<RotateCcw />}
                    onClick={() => setPhase('capture')}
                  >
                    {t('retake')}
                  </Button>
                )}
              </m.div>
            )}
          </AnimatePresence>
        </Card>
        <Card padding="lg" className="flex flex-col gap-5">
          {phase === 'done' ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 py-10 text-center">
              <CheckDraw size={72} label={t('doneTitle')} />
              <h2 className="text-title-2">{t('doneTitle')}</h2>
              <p className="text-body text-text-2">{t('doneBody')}</p>
              <Button leading={<Camera />} onClick={() => setPhase('capture')}>
                {t('another')}
              </Button>
            </div>
          ) : (
            <>
              <CardHeader
                title={t('details')}
                subtitle={phase === 'review' ? t('checkHint') : t('waitHint')}
                className="mb-0"
              />
              {phase !== 'review' ? (
                <div className="flex flex-col gap-5" aria-hidden="true">
                  {[0, 1, 2, 3].map((i) => (
                    <div key={i} className="flex flex-col gap-2">
                      <Skeleton className="h-3 w-24" rounded="xs" />
                      <Skeleton className="h-9 w-full" />
                    </div>
                  ))}
                </div>
              ) : (
                <form
                  className="flex flex-col gap-5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    setList((l) => [
                      {
                        id: `x${l.length + 1}`,
                        merchant,
                        category,
                        amount: amount ?? 0n,
                        date: r.date,
                        status: 'pending' as const,
                      },
                      ...l,
                    ]);
                    setPhase('done');
                    toast({ title: t('submitted') });
                  }}
                >
                  <m.div {...fieldMotion(0)}>
                    <Field label={t('f.merchant')}>
                      <Input
                        value={merchant}
                        onChange={(e) => setMerchant(e.target.value)}
                        boxClassName="data-[filled=true]:border-accent"
                      />
                    </Field>
                  </m.div>
                  <m.div {...fieldMotion(1)} className="grid gap-4 sm:grid-cols-2">
                    <Field label={t('f.amount')}>
                      <MoneyInput value={amount} onValueChange={setAmount} />
                    </Field>
                    <Field label={t('f.date')}>
                      <Input value={formatDate(r.date)} readOnly className="num" />
                    </Field>
                  </m.div>
                  <m.div {...fieldMotion(2)}>
                    <Field label={t('f.category')}>
                      <Select
                        value={category}
                        onValueChange={setCategory}
                        options={(['meals', 'travel', 'lodging', 'fuel'] as const).map((c) => ({
                          value: c,
                          label: t(`cat.${c}`),
                        }))}
                      />
                    </Field>
                  </m.div>
                  <m.div {...fieldMotion(3)}>
                    <Field label={t('f.project')}>
                      <Input defaultValue={r.project} />
                    </Field>
                  </m.div>
                  <m.div {...fieldMotion(4)}>
                    <p className="num text-callout text-text-2">
                      {t('taxNote', {
                        tax: formatMoney(r.tax, { paise: 'always' }),
                        gstin: r.gstin,
                      })}
                    </p>
                  </m.div>
                  <Button
                    type="submit"
                    variant="primary"
                    size="lg"
                    className={cn('mt-2', filled < 5 && 'opacity-60')}
                  >
                    {t('submit')}
                  </Button>
                </form>
              )}
            </>
          )}
        </Card>
      </div>
      <Card className="mt-6" padding="none">
        <div className="px-5 pt-5">
          <CardHeader title={t('recent')} />
        </div>
        <ul className="divide-y divide-border">
          {list.map((x) => (
            <li key={x.id} className="flex items-center gap-4 px-5 py-3">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body font-medium">{x.merchant}</span>
                <span className="block text-callout text-text-2">
                  {t(`cat.${x.category as 'meals'}`)} ·{' '}
                  <span className="num">{formatDate(x.date)}</span>
                </span>
              </span>
              <span className="num text-body font-medium">{formatMoney(x.amount)}</span>
              <Badge tone={x.status === 'approved' ? 'positive' : 'warning'}>
                {t(`status.${x.status}`)}
              </Badge>
            </li>
          ))}
        </ul>
      </Card>
    </Page>
  );
}
