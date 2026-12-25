'use client';

import {
  Banner,
  Button,
  Card,
  DescriptionList,
  Page,
  PageHeader,
  PageSkeleton,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { ApprovalPanel } from '../org/approval-panel';
import { dayText, useBenefitError, useMoney } from './hooks';
import { EnrolmentBadge } from './status';

/** One enrolment as the approver reads it: who is covered, the proofs, the share and the decision. */
export function EnrolmentRecord({ enrolmentId }: { enrolmentId: string }) {
  const t = useTranslations('benefits.enrolment');
  const relation = useTranslations('benefits.memberClass');
  const lifeEvent = useTranslations('benefits.lifeEvent.events');
  const money = useMoney();
  const errorText = useBenefitError();
  const utils = trpc.useUtils();
  const query = trpc.benefits.enrolments.get.useQuery({ enrolmentId }, { retry: false });
  const proof = trpc.benefits.enrolments.proofUrl.useMutation({
    onSuccess: (r) => window.open(r.url, '_blank', 'noopener'),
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
  const e = query.data;

  return (
    <Page>
      <PageHeader
        title={e.fullName}
        subtitle={e.policyName}
        back={{ href: '/staff/benefits/enrolments', label: t('back') }}
        meta={<EnrolmentBadge status={e.status} />}
      />
      <div className="flex flex-col gap-4">
        {e.holdReason && e.status === 'pending' && (
          <Banner
            tone="warning"
            title={t(e.holdReason === 'esi_check_failed' ? 'checkFailed' : 'held')}
          />
        )}
        {e.writeOffPaise !== null ? (
          <>
            <Banner tone="info" title={t('writesOff')} />
            <DescriptionList
              items={[
                {
                  label: t('writeOff'),
                  value: (
                    <span className="num" data-testid="write-off-amount">
                      {money(e.writeOffPaise)}
                    </span>
                  ),
                },
              ]}
            />
          </>
        ) : (
          <DescriptionList
            items={[
              { label: t('window'), value: t(`reason.${e.windowReason}` as never) },
              ...(e.windowNote ? [{ label: t('note'), value: e.windowNote }] : []),
              ...(e.lifeEvent
                ? [
                    {
                      label: t('event'),
                      value: (
                        <span data-testid="life-event-of">
                          {t('eventOn', {
                            event: lifeEvent(e.lifeEvent.event),
                            date: dayText(e.lifeEvent.date),
                          })}
                        </span>
                      ),
                    },
                  ]
                : []),
              { label: t('effective'), value: dayText(e.effectiveFrom) },
              {
                label: t('share'),
                value: (
                  <span className="num" data-testid="enrolment-share">
                    {t('aYear', { amount: money(e.annualEmployeePaise) })}
                  </span>
                ),
              },
              { label: t('before'), value: money(e.previousEmployeePaise) },
              { label: t('premium'), value: money(e.annualPremiumPaise) },
            ]}
          />
        )}
        {e.eventProofDocumentId && (
          <div>
            <Button onClick={() => proof.mutate({ documentId: e.eventProofDocumentId! })}>
              {t('eventProof')}
            </Button>
          </div>
        )}
        {e.lines.length === 0 && e.writeOffPaise === null && (
          <Banner tone="info" title={t('endsCover')} />
        )}
        <ul className="flex flex-col gap-2" aria-label={t('members')}>
          {e.lines.map((line) => (
            <li key={line.dependantId ?? 'self'}>
              <Card
                className="flex flex-wrap items-center justify-between gap-2"
                data-testid="line"
              >
                <span className="min-w-0">
                  <span className="block text-callout">{line.fullName}</span>
                  <span className="block text-caption text-text-2">
                    {relation(line.memberClass)}
                    {line.dateOfBirth ? ` · ${t('born', { date: dayText(line.dateOfBirth) })}` : ''}
                    {' · '}
                    {t('aYear', { amount: money(line.employeePaise) })}
                  </span>
                </span>
                {line.proofDocumentId && (
                  <Button
                    size="sm"
                    onClick={() => proof.mutate({ documentId: line.proofDocumentId! })}
                  >
                    {t('openProof')}
                  </Button>
                )}
              </Card>
            </li>
          ))}
        </ul>
        {e.status === 'pending' && e.approvalRequestId && (
          <ApprovalPanel
            requestId={e.approvalRequestId}
            onDecided={() => void utils.benefits.invalidate()}
          />
        )}
      </div>
    </Page>
  );
}
