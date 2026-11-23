import { PortalShell } from '@solarhr/ui';
import { getEnv } from '@solarhr/core';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { redirect } from 'next/navigation';
import { SitePasswordForm } from '../../components/demo/site-password-form';
import { safeNextPath } from '../../lib/route-access';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('demo.sitePassword');
  return { title: t('title'), robots: { index: false } };
}

/** The site password screen (only when SITE_PASSWORD is set). Plain form post: works before the page hydrates. */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string }>;
}) {
  if (!getEnv().SITE_PASSWORD) redirect('/');
  const { next, error } = await searchParams;
  const t = await getTranslations('auth');
  return (
    <PortalShell orgName={t('brand')}>
      <SitePasswordForm next={safeNextPath(next, '/')} failed={error === '1'} />
    </PortalShell>
  );
}
