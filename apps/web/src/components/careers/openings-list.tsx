import { ChevronRight, MapPin } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { PublicOpening } from '@solarhr/module-recruitment';

/**
 * The list of live openings: one row per role, the whole row the link. Rendered on the server: plain
 * links, nothing to hydrate.
 */
export function OpeningsList({ openings }: { openings: PublicOpening[] }) {
  const t = useTranslations('hiring.careers.list');
  return (
    <ul
      className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface"
      aria-label={t('results')}
      data-testid="openings-list"
    >
      {openings.map((o) => (
        <li key={o.slug}>
          <Link
            href={`/careers/${o.slug}`}
            className="grid grid-cols-[minmax(0,1fr)_20px] items-center gap-x-4 gap-y-1 px-4 py-4 hover:bg-row-hover focus-visible:outline-offset-[-2px] md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_20px] md:px-5"
          >
            <h2 className="min-w-0 break-words text-headline">{o.title}</h2>
            <ChevronRight
              aria-hidden="true"
              className="col-start-2 row-span-2 row-start-1 size-[20px] text-text-2 md:col-start-3 md:row-span-1"
            />
            <p className="col-start-1 row-start-2 flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-callout text-text-2 md:col-start-2 md:row-start-1 md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_88px]">
              <span className="min-w-0 break-words">{o.department}</span>
              <span className="inline-flex min-w-0 items-center gap-1">
                <MapPin aria-hidden="true" className="size-[16px] shrink-0" />
                <span className="min-w-0 break-words">{o.location}</span>
              </span>
              <span>{t(`type.${o.employmentType}`)}</span>
            </p>
          </Link>
        </li>
      ))}
    </ul>
  );
}
