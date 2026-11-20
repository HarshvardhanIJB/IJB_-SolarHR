'use client';

import { Button, PortalShell } from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { HydrationMarker } from '../auth/hydration-marker';

/** PortalShell for the public career pages: the organisation's name, and a way back to your applications. */
export function CareersChrome({
  orgName,
  candidate,
  children,
}: {
  orgName: string;
  candidate: boolean;
  children: ReactNode;
}) {
  const t = useTranslations('hiring.careers');
  return (
    <PortalShell
      orgName={orgName}
      className="max-w-(--container-content)"
      actions={
        <>
          <Button asChild variant="ghost" size="sm" className="hidden sm:inline-flex">
            <Link href="/careers">{t('allOpenings')}</Link>
          </Button>
          {candidate && (
            <Button asChild variant="ghost" size="sm">
              <Link href="/candidate/applications">{t('myApplications')}</Link>
            </Button>
          )}
        </>
      }
    >
      <HydrationMarker />
      {children}
    </PortalShell>
  );
}
