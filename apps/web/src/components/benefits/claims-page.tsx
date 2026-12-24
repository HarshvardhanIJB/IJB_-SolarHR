'use client';

import { Button, CollectionPage, EmptyState, Skeleton } from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { ClaimCard } from './claim-list';
import { ClaimStepSheet, RecordClaimSheet } from './claim-sheets';
import { useBenefitAccess, type ClaimRow } from './hooks';
import { BenefitsNav } from './section-nav';

/** The claims log: every claim recorded, where it stands and each step's date. */
export function ClaimsPage() {
  const t = useTranslations('benefits.claims');
  const access = useBenefitAccess();
  const list = trpc.benefits.claims.list.useQuery(undefined, { retry: false });
  const members = trpc.benefits.members.list.useQuery({}, { retry: false });
  const [recording, setRecording] = useState(false);
  const [stepping, setStepping] = useState<ClaimRow | null>(null);

  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          actions: access.claimManage ? (
            <Button
              variant="primary"
              leading={<Plus />}
              onClick={() => setRecording(true)}
              data-testid="record-claim"
            >
              {t('record')}
            </Button>
          ) : undefined,
        }}
        above={
          <>
            <BenefitsNav />
            {list.isError && <LoadError query={list} />}
          </>
        }
        table={
          list.isLoadingError ? null : !list.data ? (
            <Skeleton className="h-48" rounded="card" />
          ) : list.data.length === 0 ? (
            <EmptyState
              illustration="documents"
              title={t('emptyTitle')}
              description={t('emptyText')}
            />
          ) : (
            <div className="flex flex-col gap-3">
              {list.data.map((claim) => (
                <ClaimCard
                  key={claim.id}
                  claim={claim}
                  showPerson
                  onStep={access.claimManage ? setStepping : undefined}
                />
              ))}
            </div>
          )
        }
      />
      <RecordClaimSheet
        open={recording}
        onClose={() => setRecording(false)}
        mode="staff"
        members={(members.data ?? [])
          .filter((m) => m.state === 'covered' || m.state === 'ending')
          .map((m) => ({
            memberId: m.id,
            label: `${m.fullName} · ${m.personName} · ${m.policyName}`,
          }))}
      />
      <ClaimStepSheet claim={stepping} onClose={() => setStepping(null)} mode="staff" />
    </>
  );
}
