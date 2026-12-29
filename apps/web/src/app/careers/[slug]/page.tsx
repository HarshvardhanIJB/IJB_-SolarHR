import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Button } from '@solarhr/ui';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { getCareerBrand, getPublicOpening, type PublicOpening } from '@solarhr/module-recruitment';
import { BackLink } from '../../../components/careers/back-link';
import { OpeningDetail } from '../../../components/careers/opening-detail';
import { careersOrgId } from '../../../server/careers';
import { getDb } from '../../../server/db';

/** Rendered per request: the list changes whenever HR publishes, and there is no database at build time. */
export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ src?: string }> };

const SCHEMA_TYPES = {
  full_time: 'FULL_TIME',
  part_time: 'PART_TIME',
  contract: 'CONTRACTOR',
  internship: 'INTERN',
} as const;

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** schema.org JobPosting for search engines. Only what the page itself shows. */
function jobPosting(opening: PublicOpening, org: string, url: string) {
  const description = [
    opening.summary,
    opening.description.summary,
    opening.description.responsibilities.length > 0
      ? `<ul>${opening.description.responsibilities.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>`
      : '',
    opening.keyRequirements.length > 0
      ? `<ul>${opening.keyRequirements.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>`
      : '',
  ]
    .filter(Boolean)
    .map((part) => (part.startsWith('<ul>') ? part : `<p>${escapeHtml(part)}</p>`))
    .join('');
  return {
    '@context': 'https://schema.org/',
    '@type': 'JobPosting',
    title: opening.title,
    description,
    datePosted: opening.publishedAt?.slice(0, 10),
    ...(opening.closesOn ? { validThrough: opening.closesOn } : {}),
    employmentType: SCHEMA_TYPES[opening.employmentType],
    hiringOrganization: { '@type': 'Organization', name: org },
    jobLocation: {
      '@type': 'Place',
      address: {
        '@type': 'PostalAddress',
        addressLocality: opening.location,
        addressCountry: 'IN',
      },
    },
    directApply: true,
    url,
  };
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const orgId = await careersOrgId();
  const { db } = getDb();
  const [found, brand] = await Promise.all([
    getPublicOpening(db, orgId, slug),
    getCareerBrand(db, orgId),
  ]);
  if (found.state === 'open') {
    const o = found.opening;
    return {
      title: `${o.title}, ${o.location}`,
      description: o.summary,
      alternates: { canonical: `/careers/${slug}` },
      openGraph: { title: `${o.title} · ${brand.name}`, description: o.summary, type: 'website' },
    };
  }
  // Closed or unknown pages are not for search results.
  const t = await getTranslations('hiring.careers');
  return {
    title: found.state === 'closed' ? found.title : t('notFoundTitle'),
    robots: { index: false },
  };
}

/** /careers/[slug]: one opening, with its apply link. Closed openings say so, kindly. */
export default async function Page({ params, searchParams }: Props) {
  const { slug } = await params;
  const { src } = await searchParams;
  const orgId = await careersOrgId();
  const { db } = getDb();
  const found = await getPublicOpening(db, orgId, slug);
  if (found.state === 'missing') notFound();
  const t = await getTranslations('hiring.careers.job');
  if (found.state === 'closed') {
    return (
      <section
        className="mx-auto flex max-w-xl flex-col items-start gap-4"
        data-testid="opening-closed"
      >
        <h1 className="text-title-1">{found.title}</h1>
        <p className="text-body text-text-2">{t('closedBody')}</p>
        <Button asChild variant="primary">
          <Link href="/careers">{t('seeAll')}</Link>
        </Button>
      </section>
    );
  }
  const brand = await getCareerBrand(db, orgId);
  const applyHref = `/careers/${slug}/apply${src && /^[a-z0-9]{4,20}$/.test(src) ? `?src=${src}` : ''}`;
  const structured = JSON.stringify(
    jobPosting(found.opening, brand.name, `/careers/${slug}`),
  ).replace(/</g, '\\u003c');
  return (
    <div className="mx-auto flex max-w-(--container-reading) flex-col gap-6">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: structured }} />
      <BackLink href="/careers">{t('back')}</BackLink>
      <OpeningDetail opening={found.opening} />
      {/* In view all the way down, on its own strip: it follows the text and never covers the end of it. */}
      <div className="sticky bottom-0 z-10 -mx-4 flex border-t border-border bg-bg px-4 pb-[calc(12px+env(safe-area-inset-bottom))] pt-[12px] sm:mx-0 sm:px-0">
        <Button asChild variant="primary" size="lg" className="w-full sm:w-auto">
          <Link href={applyHref}>{t('apply')}</Link>
        </Button>
      </div>
    </div>
  );
}
