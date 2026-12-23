'use client';

import { Badge, type Tone } from '@solarhr/ui';
import { useTranslations } from 'next-intl';

const tones: Record<string, Tone> = {
  none: 'neutral',
  notInvited: 'warning',
  invited: 'accent',
  active: 'positive',
  disabled: 'negative',
};

/** Where a login stands: waiting for its first password (invited or not), active, or disabled. */
export function LoginStateBadge({ state }: { state: string }) {
  const t = useTranslations('access.state');
  return (
    <Badge tone={tones[state] ?? 'neutral'}>
      <span data-testid="login-state">{t(state as never)}</span>
    </Badge>
  );
}
