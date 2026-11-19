'use client';

import {
  Avatar,
  Badge,
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  DecisionBar,
  GradePill,
  Page,
  PageHeader,
  PdfFrame,
  SharedElement,
  Tag,
  Timeline,
  cn,
  formatMoney,
  sharedName,
  toast,
  useHotkey,
} from '@solarhr/ui';
import { CalendarPlus, Mail, Phone, ThumbsDown, ThumbsUp } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { candidates } from '../data/hiring';

function Dots({ value, label }: { value: number; label: string }) {
  return (
    <span role="img" aria-label={label} className="inline-flex gap-1">
      {[1, 2, 3, 4].map((i) => (
        <span
          key={i}
          className={cn('size-2 rounded-full', i <= value ? 'bg-accent' : 'bg-surface-3')}
        />
      ))}
    </span>
  );
}

export function CandidateScreen() {
  const t = useTranslations('screens.candidate');
  const tp = useTranslations('showcase.pipeline');
  const router = useRouter();
  const params = useSearchParams();
  const c = candidates.find((x) => x.id === params.get('id')) ?? candidates[0]!;
  const [reject, setReject] = useState(false);
  useHotkey('o', () => router.push(`/showcase/screens/offer?candidate=${c.id}`));
  useHotkey('r', () => setReject(true));

  const competencies = ['planning', 'delivery', 'safety', 'stakeholders'] as const;
  const scorecards = [
    { by: 'Rajat Verma', role: t('roles.hm'), rec: 'yes' as const, scores: [4, 4, 3, 3] },
    { by: 'Priya Subramanian', role: t('roles.peer'), rec: 'yes' as const, scores: [3, 4, 4, 3] },
    { by: 'Gaurav Pandey', role: t('roles.safety'), rec: 'mixed' as const, scores: [3, 3, 4, 2] },
  ];

  return (
    <Page className="pb-36">
      <PageHeader
        back={{ href: '/showcase/screens/pipeline', label: t('back') }}
        title={c.name}
        leading={
          <SharedElement name={sharedName('candidate', c.id)}>
            <span className="inline-flex">
              <Avatar name={c.name} size="xl" />
            </span>
          </SharedElement>
        }
        subtitle={`${c.currentTitle} · ${c.currentCompany}`}
        meta={
          <>
            <Badge tone="accent">{tp(`stages.${c.stage}`)}</Badge>
            <Tag tint={5}>{c.source}</Tag>
            <span className="text-callout text-text-2">{t('appliedFor')}</span>
            <GradePill grade="L7" />
          </>
        }
        actions={
          <>
            <Button leading={<Mail />}>{t('email')}</Button>
            <Button leading={<Phone />}>{t('call')}</Button>
          </>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <section aria-label={t('resume')}>
          <PdfFrame title={t('resumeFile', { name: c.name })} printable={false} fit="reflow">
            <article className="p-6 text-body @lg:p-12">
              <header className="border-b border-border pb-5">
                <h2 className="text-title-1">{c.name}</h2>
                <p className="mt-1 text-text-2">
                  {c.currentTitle} · {c.location} · {t('years', { count: c.experienceYears })}
                </p>
              </header>
              <h3 className="mt-6 text-caption font-semibold uppercase tracking-wide text-text-2">
                {t('cv.summary')}
              </h3>
              <p className="mt-2">{t('cv.summaryText', { years: c.experienceYears })}</p>
              <h3 className="mt-6 text-caption font-semibold uppercase tracking-wide text-text-2">
                {t('cv.experience')}
              </h3>
              <div className="mt-2 flex flex-col gap-4">
                <div>
                  <p className="font-semibold">
                    {c.currentTitle}, {c.currentCompany}
                  </p>
                  <p className="text-callout text-text-2">2021 – {t('cv.present')}</p>
                  <ul className="mt-1 list-disc pl-5 text-callout">
                    <li>{t('cv.b1')}</li>
                    <li>{t('cv.b2')}</li>
                    <li>{t('cv.b3')}</li>
                  </ul>
                </div>
                <div>
                  <p className="font-semibold">{t('cv.prevRole')}</p>
                  <p className="text-callout text-text-2">2016 – 2021</p>
                  <ul className="mt-1 list-disc pl-5 text-callout">
                    <li>{t('cv.b4')}</li>
                    <li>{t('cv.b5')}</li>
                  </ul>
                </div>
              </div>
              <h3 className="mt-6 text-caption font-semibold uppercase tracking-wide text-text-2">
                {t('cv.skills')}
              </h3>
              <div className="mt-2 flex flex-wrap gap-2">
                {c.skills.map((s) => (
                  <Tag key={s}>{s}</Tag>
                ))}
              </div>
              <h3 className="mt-6 text-caption font-semibold uppercase tracking-wide text-text-2">
                {t('cv.education')}
              </h3>
              <p className="mt-2">{t('cv.degree')}</p>
            </article>
          </PdfFrame>
        </section>
        <aside className="flex flex-col gap-6">
          <Card>
            <CardHeader title={t('snapshot')} />
            <dl className="grid grid-cols-3 gap-3 text-center">
              <div className="rounded-card bg-surface-2 p-3">
                <dt className="text-caption font-normal text-text-2">{t('match')}</dt>
                <dd className="num text-title-2">{c.match}</dd>
              </div>
              <div className="rounded-card bg-surface-2 p-3">
                <dt className="text-caption font-normal text-text-2">{t('notice')}</dt>
                <dd className="num text-title-2">{t('days', { count: c.noticeDays })}</dd>
              </div>
              <div className="rounded-card bg-surface-2 p-3">
                <dt className="text-caption font-normal text-text-2">{t('currentCtc')}</dt>
                <dd className="num text-title-2">{formatMoney(c.currentCtc, { compact: true })}</dd>
              </div>
            </dl>
          </Card>
          <Card>
            <CardHeader title={t('scorecards')} subtitle={t('scorecardsSub')} />
            <ul className="flex flex-col divide-y divide-border">
              {scorecards.map((s) => (
                <li key={s.by} className="py-3 first:pt-0 last:pb-0">
                  <div className="mb-2 flex items-center gap-2.5">
                    <Avatar name={s.by} size="sm" decorative />
                    <span className="min-w-0 flex-1">
                      <span className="block text-callout font-semibold">{s.by}</span>
                      <span className="block text-caption font-normal text-text-2">{s.role}</span>
                    </span>
                    <Badge
                      tone={s.rec === 'yes' ? 'positive' : 'warning'}
                      icon={
                        s.rec === 'yes' ? (
                          <ThumbsUp aria-hidden="true" />
                        ) : (
                          <ThumbsDown aria-hidden="true" />
                        )
                      }
                    >
                      {t(`rec.${s.rec}`)}
                    </Badge>
                  </div>
                  <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5">
                    {competencies.map((k, i) => (
                      <div key={k} className="flex items-center justify-between gap-2">
                        <dt className="text-callout text-text-2">{t(`comp.${k}`)}</dt>
                        <dd>
                          <Dots
                            value={s.scores[i] ?? 0}
                            label={t('outOf', { score: s.scores[i] ?? 0 })}
                          />
                        </dd>
                      </div>
                    ))}
                  </dl>
                </li>
              ))}
            </ul>
          </Card>
          <Card>
            <CardHeader title={t('timeline')} />
            <Timeline
              items={[
                {
                  id: '1',
                  actor: 'Gaurav Pandey',
                  title: t('tl.e1'),
                  time: t('tl.t1'),
                  body: t('tl.b1'),
                },
                {
                  id: '2',
                  actor: 'Rajat Verma',
                  title: t('tl.e2'),
                  time: t('tl.t2'),
                  tone: 'positive',
                },
                { id: '3', actor: 'Kabir Malhotra', title: t('tl.e3'), time: t('tl.t3') },
                {
                  id: '4',
                  title: t('tl.e4', { source: c.source }),
                  time: t('tl.t4'),
                  tone: 'accent',
                },
              ]}
            />
          </Card>
        </aside>
      </div>
      <DecisionBar>
        <p className="hidden min-w-0 flex-1 truncate text-callout text-text sm:block">
          {t('decisionHint')}
        </p>
        <Button variant="destructive" onClick={() => setReject(true)} aria-keyshortcuts="r">
          {t('reject')}
        </Button>
        <Button leading={<CalendarPlus />}>{t('schedule')}</Button>
        <Button
          variant="primary"
          onClick={() => router.push(`/showcase/screens/offer?candidate=${c.id}`)}
          aria-keyshortcuts="o"
        >
          {t('makeOffer')}
        </Button>
      </DecisionBar>
      <ConfirmDialog
        open={reject}
        onOpenChange={setReject}
        destructive
        title={t('rejectTitle', { name: c.name })}
        description={t('rejectBody')}
        confirmLabel={t('reject')}
        onConfirm={() =>
          toast({ title: t('rejected'), action: { label: t('undo'), onClick: () => {} } })
        }
      />
    </Page>
  );
}
