'use client';

import { Button, PortalShell, requestLeave } from '@solarhr/ui';
import { LogOut } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import type { Area } from '../../lib/route-access';
import { SuggestButton } from '../demo/suggest-button';
import { HydrationMarker } from './hydration-marker';
import { useSignOut } from './sign-out';

/** PortalShell for signed-in pages (candidate area, two-step set-up) with a sign-out action. */
export function SignedInPortal({
  area,
  demo = false,
  children,
}: {
  area: Area;
  /** Demo mode (DEMO_MODE): adds the "Suggest a change" button. */
  demo?: boolean;
  children: ReactNode;
}) {
  const t = useTranslations('auth');
  const { signOut, pending } = useSignOut(area);
  return (
    <PortalShell
      orgName={t('brand')}
      actions={
        <Button
          variant="ghost"
          size="sm"
          leading={<LogOut aria-hidden="true" />}
          loading={pending}
          // A form with unsaved changes asks first, as the staff shell's sign-out does.
          onClick={() => requestLeave(() => void signOut())}
        >
          {t('landing.signOut')}
        </Button>
      }
    >
      <HydrationMarker />
      {children}
      {demo && <SuggestButton />}
    </PortalShell>
  );
}
