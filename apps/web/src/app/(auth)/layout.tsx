import { PortalShell } from '@solarhr/ui';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { HydrationMarker } from '../../components/auth/hydration-marker';
import { redirectIfSignedIn } from '../../lib/server-session';

/** Chrome for every screen shown before sign-in. Signed-in people are sent to their own home. */
export default async function AuthLayout({ children }: { children: ReactNode }) {
  await redirectIfSignedIn();
  const t = await getTranslations('auth');
  return (
    <PortalShell orgName={t('brand')}>
      <HydrationMarker />
      {children}
    </PortalShell>
  );
}
