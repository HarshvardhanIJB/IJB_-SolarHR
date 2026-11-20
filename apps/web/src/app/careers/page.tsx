import type { Metadata } from 'next';
import { getCareerBrand, listPublicOpenings } from '@solarhr/module-recruitment';
import { getTranslations } from 'next-intl/server';
import { Button } from '@solarhr/ui';
import Link from 'next/link';
import { CareersFilters } from '../../components/careers/careers-filters';
import { OpeningsList } from '../../components/careers/openings-list';
import { careersOrgId } from '../../server/careers';
import { getDb } from '../../server/db';

/** Rendered per request: the list changes whenever HR publishes, and there is no database at build time. */
export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('hiring.careers.list');
  const brand = await getCareerBrand(getDb().db, await careersOrgId());
  return {
    title: t('title'),
    description: t('metaDescription', { org: brand.name }),
    alternates: { canonical: '/careers' },
  };
}

type Search = { q?: string; department?: string; location?: string };

/** /careers: the branded list of published openings. Search and filters are in the address. */
export default async function Page({ searchParams }: { searchParams: Promise<Search> }) {
  const t = await getTranslations('hiring.careers.list');
  const params = await searchParams;
  const orgId = await careersOrgId();
  const { db } = getDb();
  const [brand, everything] = await Promise.all([
    getCareerBrand(db, orgId),
    listPublicOpenings(db, orgId),
  ]);
  const filter = {
    ...(params.q ? { q: params.q.slice(0, 80) } : {}),
    ...(params.department ? { department: params.department } : {}),
    ...(params.location ? { location: params.location } : {}),
  };
  const filtered = Object.keys(filter).length > 0;
  const shown = filtered ? await listPublicOpenings(db, orgId, filter) : everything;
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-8">
      <header className="flex flex-col gap-3">
        <h1 className="text-title-1 md:text-display">{t('heading')}</h1>
        <p className="text-headline font-normal text-text-2">{t('lead', { org: brand.name })}</p>
      </header>
      {everything.openings.length > 0 && (
        <CareersFilters departments={everything.departments} locations={everything.locations} />
      )}
      <p role="status" className="text-callout text-text-2">
        {t('count', { count: shown.openings.length })}
      </p>
      {shown.openings.length > 0 ? (
        <OpeningsList openings={shown.openings} />
      ) : (
        <section className="flex flex-col items-start gap-3 rounded-hero border border-border bg-surface p-6 shadow-card">
          <h2 className="text-title-2">{filtered ? t('noMatchTitle') : t('noneTitle')}</h2>
          <p className="text-body text-text-2">{filtered ? t('noMatchBody') : t('noneBody')}</p>
          {filtered && (
            <Button asChild>
              <Link href="/careers">{t('clear')}</Link>
            </Button>
          )}
        </section>
      )}
    </div>
  );
}
