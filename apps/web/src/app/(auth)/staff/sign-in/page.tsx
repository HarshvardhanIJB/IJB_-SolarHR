import type { Metadata } from 'next';
import { findOrgIdBySlug, getEnv, listDemoPeople } from '@solarhr/core';
import { getTranslations } from 'next-intl/server';
import { DemoSignInPanel } from '../../../../components/demo/demo-sign-in-panel';
import { getDb } from '../../../../server/db';
import { StaffSignInForm } from '../../../../components/auth/staff-sign-in-form';
import { safeNextPath } from '../../../../lib/route-access';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.staffSignIn');
  return { title: t('title') };
}

export default async function Page({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  const safe = safeNextPath(next, '');
  const env = getEnv();
  // Demo mode only: the seeded demo people, so a reviewer needs no password list.
  const people = env.DEMO_MODE
    ? await (async () => {
        const { db } = getDb();
        return listDemoPeople(db, await findOrgIdBySlug(db, env.AUTH_ORG_SLUG));
      })()
    : [];
  if (people.length === 0) return <StaffSignInForm next={safe || null} />;
  return (
    <div className="flex flex-col gap-10">
      <StaffSignInForm next={safe || null} />
      <DemoSignInPanel people={people} next={safe || null} />
    </div>
  );
}
