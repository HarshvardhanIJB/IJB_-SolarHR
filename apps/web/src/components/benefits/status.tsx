'use client';

import { Badge } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { CLAIM_TONE, ENROLMENT_TONE, MEMBER_TONE } from './hooks';

function StateBadge({ group, value }: { group: 'enrolment' | 'claim' | 'member'; value: string }) {
  const t = useTranslations('benefits.status');
  const tones = { enrolment: ENROLMENT_TONE, claim: CLAIM_TONE, member: MEMBER_TONE }[group];
  return (
    <Badge tone={tones[value] ?? 'neutral'} icon={false}>
      <span data-testid={`${group}-status`} data-status={value}>
        {t(`${group}.${value}` as never)}
      </span>
    </Badge>
  );
}

export const EnrolmentBadge = ({ status }: { status: string }) => (
  <StateBadge group="enrolment" value={status} />
);
export const ClaimBadge = ({ status }: { status: string }) => (
  <StateBadge group="claim" value={status} />
);
export const MemberBadge = ({ state }: { state: string }) => (
  <StateBadge group="member" value={state} />
);
