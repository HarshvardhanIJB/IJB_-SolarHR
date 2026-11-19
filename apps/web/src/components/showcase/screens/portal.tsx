'use client';

import {
  Button,
  CheckDraw,
  Field,
  FileUploader,
  Input,
  PortalShell,
  ProgressRing,
  SolarBloom,
  UploadList,
  formatMoney,
  usePreset,
  useHoldToConfirm,
  type UploadItem,
  AnimatePresence,
  m,
} from '@solarhr/ui';
import { ArrowLeft, ArrowRight, Check, HelpCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';

type StepId = 'welcome' | 'details' | 'documents' | 'offer' | 'done';
const order: StepId[] = ['welcome', 'details', 'documents', 'offer', 'done'];
const required = ['pan', 'aadhaar', 'degree', 'relieving'] as const;

/** Candidate portal: one step per screen, large type, progress ring, document capture, celebration. */
export function PortalScreen() {
  const t = useTranslations('screens.portal');
  const smooth = usePreset('smooth');
  const [i, setI] = useState(0);
  const [dir, setDir] = useState(1);
  const step = order[i] ?? 'welcome';
  const [docs, setDocs] = useState<Record<string, UploadItem | null>>({
    pan: {
      id: 'pan',
      name: 'pan-card.jpg',
      size: '412 KB',
      status: 'done',
      message: t('docs.panOk'),
    },
    aadhaar: null,
    degree: null,
    relieving: null,
  });
  const go = (n: number) => {
    setDir(n > i ? 1 : -1);
    setI(n);
  };

  useEffect(() => {
    const iv = setInterval(() => {
      setDocs((d) => {
        let changed = false;
        const next = { ...d };
        for (const k of Object.keys(next)) {
          const it = next[k];
          if (!it) continue;
          if (it.status === 'uploading') {
            changed = true;
            const p = (it.progress ?? 0) + 0.25;
            next[k] = p >= 1 ? { ...it, status: 'checking', progress: 1 } : { ...it, progress: p };
          } else if (it.status === 'checking') {
            changed = true;
            next[k] = { ...it, status: 'done', message: t('docs.looksGood') };
          }
        }
        return changed ? next : d;
      });
    }, 450);
    return () => clearInterval(iv);
  }, [t]);

  const done = required.filter((k) => docs[k]?.status === 'done').length;
  const progress = (i + (step === 'documents' ? done / required.length : 0)) / (order.length - 1);
  const accept = useHoldToConfirm(900, () => go(order.indexOf('done')));

  return (
    <PortalShell
      orgName="Sunridge Solar"
      progress={progress}
      actions={
        <Button variant="ghost" size="sm" leading={<HelpCircle />}>
          {t('help')}
        </Button>
      }
    >
      <div className="relative">
        <SolarBloom show={step === 'done'} className="-inset-24" />
        <div className="mb-8 flex items-center gap-4">
          <ProgressRing value={progress} size={56} stroke={5} label={t('progress')}>
            <span className="num text-callout font-semibold">{Math.round(progress * 100)}%</span>
          </ProgressRing>
          <div>
            <p className="text-callout text-text-2">
              {t('stepOf', { n: Math.min(i + 1, 4), total: 4 })}
            </p>
            <p className="text-headline">{t(`steps.${step}`)}</p>
          </div>
        </div>
        <AnimatePresence mode="wait" initial={false} custom={dir}>
          <m.section
            key={step}
            initial={{ opacity: 0, x: dir * 32 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: dir * -32 }}
            transition={smooth}
            className="flex flex-col gap-8"
            aria-live="polite"
          >
            {step === 'welcome' && (
              <>
                <h1 className="text-display">{t('welcome.title', { name: 'Rahul' })}</h1>
                <p className="text-title-2 font-normal text-text-2">{t('welcome.body')}</p>
                <ul className="flex flex-col gap-3 text-headline font-normal">
                  {(['a', 'b', 'c'] as const).map((k) => (
                    <li key={k} className="flex items-center gap-3">
                      <span className="grid size-7 place-items-center rounded-full bg-accent-soft text-accent">
                        <Check aria-hidden="true" className="size-4" />
                      </span>
                      {t(`welcome.${k}`)}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {step === 'details' && (
              <>
                <h1 className="text-title-1">{t('details.title')}</h1>
                <div className="flex flex-col gap-5">
                  <Field label={t('details.name')}>
                    <Input
                      defaultValue="Rahul Venkatesh"
                      boxClassName="h-12 text-headline font-normal"
                    />
                  </Field>
                  <Field label={t('details.phone')} hint={t('details.phoneHint')}>
                    <Input
                      defaultValue="+91 98450 12345"
                      type="tel"
                      boxClassName="h-12 text-headline font-normal"
                    />
                  </Field>
                  <Field label={t('details.emergency')} optionalLabel={t('optional')}>
                    <Input boxClassName="h-12 text-headline font-normal" />
                  </Field>
                </div>
              </>
            )}
            {step === 'documents' && (
              <>
                <div>
                  <h1 className="text-title-1">{t('docs.title')}</h1>
                  <p className="mt-2 text-body text-text-2">
                    {t('docs.body', { done, total: required.length })}
                  </p>
                </div>
                <ul className="flex flex-col gap-4">
                  {required.map((k) => {
                    const it = docs[k];
                    return (
                      <li key={k} className="flex flex-col gap-2">
                        <p className="text-headline">{t(`docs.${k}`)}</p>
                        {it ? (
                          <UploadList
                            items={[it]}
                            onRemove={() => setDocs((d) => ({ ...d, [k]: null }))}
                          />
                        ) : (
                          <FileUploader
                            compact
                            camera
                            accept="image/*,application/pdf"
                            title={t('docs.add', { doc: t(`docs.${k}`) })}
                            hint={t('docs.hint')}
                            onFiles={(f) =>
                              setDocs((d) => ({
                                ...d,
                                [k]: {
                                  id: k,
                                  name: f[0]?.name ?? k,
                                  size: `${Math.max(1, Math.round((f[0]?.size ?? 0) / 1024))} KB`,
                                  status: 'uploading',
                                  progress: 0,
                                },
                              }))
                            }
                          />
                        )}
                      </li>
                    );
                  })}
                </ul>
                <Button
                  variant="link"
                  onClick={() =>
                    setDocs((d) =>
                      Object.fromEntries(
                        required.map((k) => [
                          k,
                          d[k] ?? {
                            id: k,
                            name: `${k}.jpg`,
                            size: '380 KB',
                            status: 'uploading',
                            progress: 0,
                          },
                        ]),
                      ),
                    )
                  }
                >
                  {t('docs.simulate')}
                </Button>
              </>
            )}
            {step === 'offer' && (
              <>
                <h1 className="text-title-1">{t('offer.title')}</h1>
                <div className="rounded-hero border border-border bg-surface p-6 shadow-card">
                  <p className="text-callout text-text-2">{t('offer.ctc')}</p>
                  <p className="num text-hero">{formatMoney(28_60_000_00n)}</p>
                  <dl className="mt-4 grid grid-cols-2 gap-4">
                    <div>
                      <dt className="text-callout text-text-2">{t('offer.inHand')}</dt>
                      <dd className="num text-headline">{formatMoney(1_49_850_00n)}</dd>
                    </div>
                    <div>
                      <dt className="text-callout text-text-2">{t('offer.joining')}</dt>
                      <dd className="num text-headline">1 Dec 2026</dd>
                    </div>
                  </dl>
                </div>
                <button
                  type="button"
                  onPointerDown={accept.start}
                  onPointerUp={accept.cancel}
                  onPointerLeave={accept.cancel}
                  onKeyDown={(e) =>
                    (e.key === ' ' || e.key === 'Enter') &&
                    !e.repeat &&
                    (e.preventDefault(), accept.start())
                  }
                  onKeyUp={(e) => (e.key === ' ' || e.key === 'Enter') && accept.cancel()}
                  className="relative h-16 overflow-hidden rounded-sheet bg-accent-fill text-headline text-on-accent shadow-card transition-transform active:scale-[0.98]"
                >
                  <m.span
                    aria-hidden="true"
                    className="absolute inset-0 origin-left bg-on-accent/20"
                    style={{ scaleX: accept.progress }}
                  />
                  <span className="relative">{t('offer.accept')}</span>
                </button>
                <p className="text-center text-callout text-text-2">{t('offer.holdHint')}</p>
              </>
            )}
            {step === 'done' && (
              <div className="flex flex-col items-center gap-4 py-10 text-center">
                <CheckDraw size={96} label={t('done.title')} />
                <h1 className="text-display">{t('done.title')}</h1>
                <p className="max-w-md text-title-2 font-normal text-text-2">{t('done.body')}</p>
              </div>
            )}
          </m.section>
        </AnimatePresence>
        {step !== 'done' && step !== 'offer' && (
          <div className="mt-10 flex items-center justify-between gap-3">
            <Button
              size="lg"
              variant="ghost"
              leading={<ArrowLeft />}
              disabled={i === 0}
              onClick={() => go(i - 1)}
            >
              {t('back')}
            </Button>
            <Button
              size="lg"
              variant="primary"
              trailing={<ArrowRight />}
              disabled={step === 'documents' && done < required.length}
              onClick={() => go(i + 1)}
            >
              {step === 'welcome' ? t('start') : t('continue')}
            </Button>
          </div>
        )}
        {step === 'offer' && (
          <div className="mt-6">
            <Button variant="ghost" leading={<ArrowLeft />} onClick={() => go(i - 1)}>
              {t('back')}
            </Button>
          </div>
        )}
      </div>
    </PortalShell>
  );
}
