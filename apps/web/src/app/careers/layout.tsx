import { getSessionCookie } from 'better-auth/cookies';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { getTranslations } from 'next-intl/server';
import { getCareerBrand } from '@solarhr/module-recruitment';
import type { ReactNode } from 'react';
import { CareersChrome } from '../../components/careers/careers-chrome';
import { careersOrgId } from '../../server/careers';
import { getDb } from '../../server/db';

/** Rendered per request: the list changes whenever HR publishes, and there is no database at build time. */
export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const [brand, t] = await Promise.all([
    getCareerBrand(getDb().db, await careersOrgId()),
    getTranslations('hiring.careers'),
  ]);
  return {
    title: { default: `${t('metaTitle')} · ${brand.name}`, template: `%s · ${brand.name}` },
  };
}

/** Everything under /careers: public, in the lighter chrome, branded with the organisation's name. */
export default async function CareersLayout({ children }: { children: ReactNode }) {
  const brand = await getCareerBrand(getDb().db, await careersOrgId());
  // Only whether there is a session cookie, not who it is: the public pages stay free of sign-in
  // work (fast, and independent of it). The pages behind the link check the session properly.
  const signedIn = Boolean(getSessionCookie(await headers(), { cookiePrefix: 'solarhr' }));
  return (
    <CareersChrome orgName={brand.name} candidate={signedIn}>
      {children}
    </CareersChrome>
  );
}
