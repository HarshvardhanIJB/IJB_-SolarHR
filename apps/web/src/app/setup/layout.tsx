import { PortalShell } from '@solarhr/ui';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';

/** Chrome of the setup screen: no session exists yet, so nothing here reads one. */
export default async function SetupLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations('auth');
  return <PortalShell orgName={t('brand')}>{children}</PortalShell>;
}
