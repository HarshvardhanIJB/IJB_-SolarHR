import type { Metadata } from 'next';
import { getCareerBrand } from '@solarhr/module-recruitment';
import type { ReactNode } from 'react';
import { CareersChrome } from '../../components/careers/careers-chrome';
import { careersOrgId } from '../../server/careers';
import { getDb } from '../../server/db';
import { getServerSession } from '../../lib/server-session';

export async function generateMetadata(): Promise<Metadata> {
  const brand = await getCareerBrand(getDb().db, await careersOrgId());
  return { title: { default: `Careers · ${brand.name}`, template: `%s · ${brand.name}` } };
}

/** Everything under /careers: public, in the lighter chrome, branded with the organisation's name. */
export default async function CareersLayout({ children }: { children: ReactNode }) {
  const [brand, session] = await Promise.all([
    getCareerBrand(getDb().db, await careersOrgId()),
    getServerSession(),
  ]);
  return (
    <CareersChrome orgName={brand.name} candidate={session?.userType === 'candidate'}>
      {children}
    </CareersChrome>
  );
}
