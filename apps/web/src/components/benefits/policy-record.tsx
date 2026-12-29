'use client';

import {
  Badge,
  Button,
  Card,
  DescriptionList,
  PageSkeleton,
  RecordPage,
  TabPanel,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { SectionSideLayout } from '../section-tabs';
import { dayText, useBenefitAccess, useBenefitError, useMoney, type PolicyDetail } from './hooks';
import { BenefitsNav } from './section-nav';
import { TermsSheet } from './terms-sheet';

/** One policy: who it is offered to, its terms and premiums, and the way to activate or close it. */
export function PolicyRecord({ policyId }: { policyId: string }) {
  const t = useTranslations('benefits.policy');
  const kind = useTranslations('benefits.kind');
  const state = useTranslations('benefits.status.policy');
  const typeName = useTranslations('benefits.employmentType');
  const access = useBenefitAccess();
  const errorText = useBenefitError();
  const utils = trpc.useUtils();
  const query = trpc.benefits.policies.get.useQuery({ policyId }, { retry: false });
  const options = trpc.benefits.policies.options.useQuery(undefined, {
    enabled: access.policyManage,
    retry: false,
  });
  const [editing, setEditing] = useState(false);
  const setStatus = trpc.benefits.policies.setStatus.useMutation({
    onSuccess: () => {
      toast({ title: t('statusSaved'), tone: 'positive' });
      void utils.benefits.invalidate();
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });

  if (query.isLoadingError) {
    return (
      <div className="p-6">
        <LoadError query={query} />
      </div>
    );
  }
  if (!query.data) return <PageSkeleton kind="record" label={t('loading')} />;
  const { policy, versions } = query.data;
  const entityNames = new Map(options.data?.entities.map((e) => [e.id, e.name]));

  return (
    <SectionSideLayout nav={<BenefitsNav side />}>
      <RecordPage
        header={{
          title: policy.name,
          subtitle: `${policy.insurer} · ${policy.policyNumber}`,
          back: { href: '/staff/benefits', label: t('back') },
          meta: (
            <Badge tone={policy.status === 'active' ? 'positive' : 'neutral'} icon={false}>
              <span data-testid="policy-status">{state(policy.status)}</span>
            </Badge>
          ),
          actions: access.policyManage ? (
            <>
              {policy.status !== 'closed' && (
                <Button onClick={() => setEditing(true)} data-testid="edit-terms">
                  {versions.length === 0 ? t('addTerms') : t('changeTerms')}
                </Button>
              )}
              {policy.status === 'draft' && (
                <Button
                  variant="primary"
                  loading={setStatus.isPending}
                  disabled={versions.length === 0}
                  onClick={() => setStatus.mutate({ policyId, status: 'active' })}
                  data-testid="activate"
                >
                  {t('activate')}
                </Button>
              )}
              {policy.status === 'active' && (
                <Button
                  loading={setStatus.isPending}
                  onClick={() => setStatus.mutate({ policyId, status: 'closed' })}
                >
                  {t('close')}
                </Button>
              )}
            </>
          ) : undefined,
        }}
        tabs={[
          { value: 'terms', label: t('tabTerms') },
          { value: 'offered', label: t('tabOffered') },
        ]}
      >
        <TabPanel value="terms">
          {versions.length === 0 ? (
            <p className="text-callout text-text-2">{t('noTerms')}</p>
          ) : (
            <div className="flex flex-col gap-4">
              {[...versions].reverse().map((version) => (
                <Terms key={version.id} version={version} />
              ))}
            </div>
          )}
          <p className="mt-4 text-callout">
            <Link href="/staff/benefits/members" className="text-accent-ink underline">
              {t('seeMembers')}
            </Link>
          </p>
        </TabPanel>
        <TabPanel value="offered">
          <DescriptionList
            items={[
              { label: t('kindLabel'), value: kind(policy.kind) },
              {
                label: t('period'),
                value: `${dayText(policy.periodFrom)} – ${dayText(policy.periodTo)}`,
              },
              {
                label: t('entities'),
                value: policy.legalEntityIds
                  ? policy.legalEntityIds.map((id) => entityNames.get(id) ?? '…').join(', ')
                  : t('all'),
              },
              {
                label: t('types'),
                value: policy.employmentTypes
                  ? policy.employmentTypes.map((x) => typeName(x as never)).join(', ')
                  : t('all'),
              },
              { label: t('esi'), value: policy.excludesEsi ? t('notForEsi') : t('forEsi') },
            ]}
          />
        </TabPanel>
      </RecordPage>
      {access.policyManage && editing && (
        <TermsSheet open onClose={() => setEditing(false)} detail={query.data} />
      )}
    </SectionSideLayout>
  );
}

function Terms({ version }: { version: PolicyDetail['versions'][number] }) {
  const t = useTranslations('benefits.policy');
  const relation = useTranslations('benefits.memberClass');
  const rule = useTranslations('benefits.rule');
  const money = useMoney();
  return (
    <Card as="section" className="flex flex-col gap-3" data-testid="terms">
      <h2 className="text-headline">{t('from', { date: dayText(version.effectiveFrom) })}</h2>
      <p className="text-caption text-text-2">
        {version.covers
          .map((c) => {
            const ages =
              c.minAge !== null && c.maxAge !== null
                ? t('ages', { min: c.minAge, max: c.maxAge })
                : c.maxAge !== null
                  ? t('upTo', { max: c.maxAge })
                  : c.minAge !== null
                    ? t('atLeast', { min: c.minAge })
                    : '';
            return `${relation(c.memberClass)}${ages ? ` (${ages})` : ''}`;
          })
          .join(' · ')}
      </p>
      <ul className="flex flex-col gap-2">
        {version.rates.map((r) => (
          <li
            key={`${r.gradeId}-${r.memberClass}`}
            className="flex flex-wrap justify-between gap-2 border-b border-border pb-2 last:border-0 last:pb-0"
            data-testid="rate"
          >
            <span className="text-callout">
              {r.gradeCode ?? t('everyGrade')} · {relation(r.memberClass)}
              <span className="block text-caption text-text-2">
                {t('insured', { amount: money(r.sumInsuredPaise) })}
              </span>
            </span>
            <span className="num text-right text-callout">
              {t('premium', { amount: money(r.premiumPaise) })}
              <span className="block text-caption text-text-2">
                {t('employeePays', { amount: money(r.employeePaise) })}
              </span>
            </span>
          </li>
        ))}
      </ul>
      <p className="text-caption text-text-2">
        {[
          rule(`deductionStart.${version.deductionStart}` as never),
          rule(`partMonth.${version.partMonth}` as never),
          rule(`unpaidLeave.${version.unpaidLeave}` as never),
          rule(`exitCover.${version.exitCover}` as never),
        ].join(' · ')}
      </p>
    </Card>
  );
}
