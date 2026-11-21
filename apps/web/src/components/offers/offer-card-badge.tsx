'use client';

import { Badge } from '@solarhr/ui';
import { Gift } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { loose, stateTone } from './hooks';

/**
 * On a board card in the offer stage: where the offer stands, or that it is still to be prepared. It
 * is a label, not a control (the card is a drag handle); the way in is the card's record, which has
 * the Offer button.
 */
export function OfferCardBadge({ state }: { state: string | null }) {
  const t = useTranslations('offers.entry');
  const ts = loose(useTranslations('offers.state'));
  return (
    <span data-testid="offer-card-badge" data-state={state ?? 'none'}>
      <Badge
        tone={state ? (stateTone[state as keyof typeof stateTone] ?? 'neutral') : 'accent'}
        icon={<Gift aria-hidden="true" />}
      >
        {state ? ts(state) : t('prepare')}
      </Badge>
    </span>
  );
}
