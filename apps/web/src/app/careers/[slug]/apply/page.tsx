import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { Button } from '@solarhr/ui';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { APPLICATION_CONSENT, getPublicOpening } from '@solarhr/module-recruitment';
import { ApplyWizard } from '../../../../components/careers/apply-wizard';
import { getServerSession } from '../../../../lib/server-session';
import { careersOrgId } from '../../../../server/careers';
import { getDb } from '../../../../server/db';

/** Rendered per request: the list changes whenever HR publishes, and there is no database at build time. */
export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ src?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const found = await getPublicOpening(getDb().db, await careersOrgId(), slug);
  const t = await getTranslations('hiring.careers.apply');
  return {
    title: found.state === 'open' ? t('metaTitle', { title: found.opening.title }) : t('title'),
    // The form is not for search results.
    robots: { index: false },
  };
}

/**
 * /careers/[slug]/apply: the application, one step per screen. The first step is verifying the
 * phone with the existing candidate sign-in, so every application belongs to a verified account;
 * the visitor comes straight back here afterwards.
 */
export default async function Page({ params, searchParams }: Props) {
  const { slug } = await params;
  const { src } = await searchParams;
  const found = await getPublicOpening(getDb().db, await careersOrgId(), slug);
  if (found.state === 'missing') notFound();
  const t = await getTranslations('hiring.careers.apply');
  if (found.state === 'closed') {
    return (
      <section className="mx-auto flex max-w-xl flex-col items-start gap-4">
        <h1 className="text-title-1">{found.title}</h1>
        <p className="text-body text-text-2">{t('closed')}</p>
        <Button asChild variant="primary">
          <Link href="/careers">{t('seeAll')}</Link>
        </Button>
      </section>
    );
  }
  const trackingRef = src && /^[a-z0-9]{4,20}$/.test(src) ? src : undefined;
  const here = `/careers/${slug}/apply${trackingRef ? `?src=${trackingRef}` : ''}`;
  const session = await getServerSession();
  if (!session) redirect(`/candidate/sign-in?next=${encodeURIComponent(here)}`);
  if (session.userType === 'staff') {
    return (
      <section className="mx-auto flex max-w-xl flex-col items-start gap-4">
        <h1 className="text-title-1">{t('staffTitle')}</h1>
        <p className="text-body text-text-2">{t('staffBody')}</p>
        <Button asChild variant="primary">
          <Link href="/staff/hiring/openings">{t('staffAction')}</Link>
        </Button>
      </section>
    );
  }
  return (
    // The wizard brings a page gutter of its own: the portal's is taken back so a phone keeps the width.
    <div className="-mx-4 -mt-4">
      <ApplyWizard
        opening={found.opening}
        consent={APPLICATION_CONSENT}
        initialName={/[A-Za-z]/.test(session.name) ? session.name : ''}
        {...(trackingRef ? { trackingRef } : {})}
      />
    </div>
  );
}
