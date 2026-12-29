import type { Metadata } from 'next';
import { getCareerBrand, listPublicOpenings } from '@solarhr/module-recruitment';
import { getFormatter, getTranslations } from 'next-intl/server';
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

/** Up to this many places are named in the opening sentence; more are counted. */
const NAMED_PLACES = 4;

/**
 * /careers: whose career page this is, how many roles are open and where, then the roles. Search and
 * filters are in the address.
 */
export default async function Page({ searchParams }: { searchParams: Promise<Search> }) {
  const t = await getTranslations('hiring.careers.list');
  const format = await getFormatter();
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
    <div className="mx-auto flex max-w-4xl flex-col gap-8">
      <header className="flex flex-col gap-3">
        <h1 className="text-balance text-display">{t('heading', { org: brand.name })}</h1>
        {everything.openings.length > 0 && (
          <div className="flex flex-col gap-1">
            <p className="text-headline font-normal">
              {t('openIn', {
                count: everything.openings.length,
                places:
                  everything.locations.length > NAMED_PLACES
                    ? t('places', { count: everything.locations.length })
                    : format.list(everything.locations),
              })}
            </p>
            <p className="text-body text-text-2">{t('applyHint')}</p>
          </div>
        )}
      </header>
      {everything.openings.length > 0 && (
        <CareersFilters departments={everything.departments} locations={everything.locations} />
      )}
      {/* The opening sentence already gives the full count: shown again only for a filtered list. */}
      <p role="status" className={filtered ? 'text-callout text-text-2' : 'sr-only'}>
        {t('count', { count: shown.openings.length })}
      </p>
      {shown.openings.length > 0 ? (
        <OpeningsList openings={shown.openings} />
      ) : (
        <section className="flex flex-col items-start gap-3 border-t border-border pt-8">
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
