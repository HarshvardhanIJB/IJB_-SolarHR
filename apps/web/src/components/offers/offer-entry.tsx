'use client';

import { Badge, Button } from '@solarhr/ui';
import { Gift } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { loose, OFFER_PATHS, stateTone, useCan } from './hooks';

/**
 * The way into the offer from a candidate's record: shown for an application in the offer stage, or
 * that already has an offer, to people who may read offers. The server still decides what they see.
 */
export function OfferEntry({
  applicationId,
  stageKind,
}: {
  applicationId: string;
  stageKind: string | undefined;
}) {
  const t = useTranslations('offers.entry');
  const ts = loose(useTranslations('offers.state'));
  const { can } = useCan();
  const allowed = can('offers.offer.read');
  const states = trpc.offers.states.useQuery(
    { applicationIds: [applicationId] },
    { enabled: allowed, retry: false },
  );
  const state = states.data?.[applicationId]?.state;
  if (!allowed || (stageKind !== 'offer' && !state)) return null;
  return (
    <Button asChild leading={<Gift />} data-testid="open-offer">
      <Link href={OFFER_PATHS.workspace(applicationId)}>
        {state ? t('open') : t('prepare')}
        {state && (
          <span className="ml-2">
            <Badge tone={stateTone[state]}>{ts(state)}</Badge>
          </span>
        )}
      </Link>
    </Button>
  );
}
