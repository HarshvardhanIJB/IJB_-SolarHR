'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  Page,
  PageHeader,
  Skeleton,
  toast,
  ConfirmDialog,
} from '@solarhr/ui';
import { HeartPulse, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { ClaimCard } from './claim-list';
import { ClaimStepSheet, RecordClaimSheet } from './claim-sheets';
import { dayText, useBenefitError, useMoney, type ClaimRow, type MyPolicy } from './hooks';
import { LifeEventSheet } from './life-event-sheet';
import { EnrolmentBadge } from './status';
import { useAsk } from '../use-ask';

/** What the signed-in person has: each policy, who it covers, their share, cards and claims. */
export function MyBenefitsPage() {
  const t = useTranslations('benefits.mine');
  const overview = trpc.benefits.mine.overview.useQuery(undefined, { retry: false });
  const claims = trpc.benefits.mine.claims.useQuery(undefined, { retry: false });
  const [eventOpen, setEventOpen] = useState(false);
  const [recording, setRecording] = useState(false);
  const [stepping, setStepping] = useState<ClaimRow | null>(null);

  const data = overview.data;
  const members = (data?.policies ?? []).flatMap((policy) =>
    policy.covered.map((m) => ({ memberId: m.id, label: `${m.fullName} · ${policy.name}` })),
  );

  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          data?.personId ? (
            <Button leading={<Plus />} onClick={() => setEventOpen(true)} data-testid="life-event">
              {t('lifeEvent')}
            </Button>
          ) : undefined
        }
      />
      {overview.isError && <LoadError query={overview} />}
      {!data ? (
        overview.isError ? null : (
          <Skeleton className="h-48" rounded="card" />
        )
      ) : data.policies.length === 0 ? (
        <EmptyState illustration="documents" title={t('emptyTitle')} description={t('emptyText')} />
      ) : (
        <div className="flex flex-col gap-4">
          {data.policies.map((policy) => (
            <PolicyCard key={policy.id} policy={policy} nominees={data.nominees} />
          ))}
        </div>
      )}

      {data && members.length + (claims.data?.length ?? 0) > 0 && (
        <section className="mt-8 flex flex-col gap-3" aria-label={t('claims')}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-headline">{t('claims')}</h2>
            {members.length > 0 && (
              <Button onClick={() => setRecording(true)} data-testid="record-claim">
                {t('recordClaim')}
              </Button>
            )}
          </div>
          {claims.isError && <LoadError query={claims} />}
          {claims.data?.length === 0 && <p className="text-callout text-text-2">{t('noClaims')}</p>}
          {claims.data?.map((claim) => (
            <ClaimCard key={claim.id} claim={claim} showPerson={false} onStep={setStepping} />
          ))}
        </section>
      )}

      <LifeEventSheet open={eventOpen} onClose={() => setEventOpen(false)} />
      <RecordClaimSheet
        open={recording}
        onClose={() => setRecording(false)}
        mode="own"
        members={members}
      />
      <ClaimStepSheet claim={stepping} onClose={() => setStepping(null)} mode="own" />
    </Page>
  );
}

function PolicyCard({
  policy,
  nominees,
}: {
  policy: MyPolicy;
  nominees: { fullName: string; relation: string; shareBp: number }[];
}) {
  const t = useTranslations('benefits.mine');
  const relation = useTranslations('benefits.memberClass');
  const kind = useTranslations('benefits.kind');
  const problem = useTranslations('benefits.problem');
  const money = useMoney();
  const errorText = useBenefitError();
  const utils = trpc.useUtils();
  const card = trpc.benefits.mine.cardUrl.useMutation({
    onSuccess: (r) => window.open(r.url, '_blank', 'noopener'),
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  const withdraw = trpc.benefits.mine.withdraw.useMutation({
    onSuccess: () => {
      toast({ title: t('withdrawn'), tone: 'positive' });
      void utils.benefits.invalidate();
      void utils.approvals.invalidate();
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  const withdrawing = useAsk<true>();
  const enrolHref = `/staff/me/benefits/enrol?policy=${policy.id}`;
  const waiting = policy.enrolment?.status === 'pending';
  const sentBack = policy.enrolment?.status === 'sent_back';

  return (
    <Card as="section" padding="lg" className="flex flex-col gap-4" data-testid="policy-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <HeartPulse aria-hidden className="mt-1 size-5 shrink-0 text-text-2" />
          <div className="min-w-0">
            <h2 className="text-headline">{policy.name}</h2>
            <p className="text-caption text-text-2">
              {kind(policy.kind)} · {policy.insurer} · {policy.policyNumber} ·{' '}
              {t('period', { from: dayText(policy.periodFrom), to: dayText(policy.periodTo) })}
            </p>
          </div>
        </div>
        {policy.enrolment && <EnrolmentBadge status={policy.enrolment.status} />}
      </div>

      {waiting && (
        <Banner tone="info" title={t('waitingTitle')}>
          {policy.held ? t('heldText') : t('waitingText')}{' '}
          <Button size="sm" loading={withdraw.isPending} onClick={() => withdrawing.ask(true)}>
            {t('withdraw')}
          </Button>
        </Banner>
      )}
      {sentBack && <Banner tone="warning" title={t('sentBackTitle')} />}
      <ConfirmDialog
        open={withdrawing.asked !== null}
        onOpenChange={withdrawing.onOpenChange}
        title={t('withdrawTitle')}
        description={t('withdrawText')}
        confirmLabel={t('withdraw')}
        cancelLabel={t('keep')}
        destructive
        onConfirm={() => withdraw.mutate({ enrolmentId: policy.enrolment!.id })}
      />
      {policy.window && !waiting && (
        <Banner tone="info" title={t('windowTitle', { date: dayText(policy.window.to) })}>
          <Link
            href={enrolHref}
            className="text-callout text-accent-ink underline"
            data-testid="enrol-link"
          >
            {policy.covered.length > 0 ? t('change') : t('enrol')}
          </Link>
        </Banner>
      )}
      {policy.problem && policy.covered.length === 0 && (
        <p className="text-callout text-text-2">
          {problem(policy.problem)}
          {policy.problem === 'esi' && policy.esi?.checkedOn
            ? ` ${t('esiChecked', { date: dayText(policy.esi.checkedOn) })}`
            : ''}
        </p>
      )}
      {policy.esi?.answer === 'unknown' && policy.window && (
        <p className="text-caption text-text-2">{t('esiLater')}</p>
      )}
      {!policy.problem && !policy.window && policy.covered.length === 0 && !waiting && (
        <p className="text-callout text-text-2">{t('notEnrolled')}</p>
      )}

      {policy.covered.length > 0 && (
        <ul className="flex flex-col gap-2" aria-label={t('covered')}>
          {policy.covered.map((m) => (
            <li
              key={m.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-border px-3 py-2"
              data-testid="covered-member"
            >
              <div className="min-w-0">
                <p className="text-callout">
                  {m.fullName} <span className="text-text-2">· {relation(m.memberClass)}</span>
                </p>
                <p className="text-caption text-text-2">
                  {t('memberLine', {
                    number: m.memberNumber,
                    sum: money(m.sumInsuredPaise),
                    from: dayText(m.coverFrom),
                  })}
                  {m.coverTo ? ` · ${t('until', { to: dayText(m.coverTo) })}` : ''}
                </p>
              </div>
              {m.cardId ? (
                <Button size="sm" onClick={() => card.mutate({ cardId: m.cardId! })}>
                  {t('openCard')}
                </Button>
              ) : policy.kind === 'health' ? (
                <Badge tone="neutral" icon={false}>
                  {t('noCard')}
                </Badge>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {policy.annualEmployeePaise !== null && (
        <p className="text-callout" data-testid="my-share">
          {t('share', {
            month: money(policy.monthlyEmployeePaise),
            year: money(policy.annualEmployeePaise),
          })}
          {BigInt(policy.deductedPaise) > 0n
            ? ` ${t('deducted', { amount: money(policy.deductedPaise) })}`
            : ''}
        </p>
      )}

      {policy.kind === 'term' && policy.covered.length > 0 && (
        <p className="text-callout text-text-2">
          {nominees.length > 0
            ? t('nominees', {
                names: nominees
                  .map((n) => `${n.fullName} (${n.relation}, ${n.shareBp / 100}%)`)
                  .join(', '),
              })
            : t('noNominees')}
        </p>
      )}
    </Card>
  );
}
