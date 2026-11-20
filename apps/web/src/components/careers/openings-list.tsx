import { Card } from '@solarhr/ui';
import { Briefcase, MapPin } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { PublicOpening } from '@solarhr/module-recruitment';

/** The list of live openings. Rendered on the server: plain links, nothing to hydrate. */
export function OpeningsList({ openings }: { openings: PublicOpening[] }) {
  const t = useTranslations('hiring.careers.list');
  return (
    <ul className="grid gap-3" aria-label={t('results')} data-testid="openings-list">
      {openings.map((o) => (
        <li key={o.slug}>
          <Link
            href={`/careers/${o.slug}`}
            className="group block rounded-card outline-none focus-visible:ring-3 focus-visible:ring-accent-soft"
          >
            <Card interactive className="flex flex-col gap-2">
              <h2 className="text-headline group-hover:text-accent-ink">{o.title}</h2>
              <p className="line-clamp-2 text-callout text-text-2">{o.summary}</p>
              <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-callout text-text-2">
                <span className="inline-flex items-center gap-1.5">
                  <Briefcase aria-hidden="true" className="size-4" />
                  {o.department}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <MapPin aria-hidden="true" className="size-4" />
                  {o.location}
                </span>
                <span>{t(`type.${o.employmentType}`)}</span>
              </p>
            </Card>
          </Link>
        </li>
      ))}
    </ul>
  );
}
