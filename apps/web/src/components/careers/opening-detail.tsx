import { Badge, formatDate } from '@solarhr/ui';
import { Briefcase, Calendar, MapPin, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { PublicOpening } from '@solarhr/module-recruitment';

/**
 * What a candidate reads about one opening. Used by the public job page and by the preview on the
 * staff screen, so the two can never differ. Renders on the server; it holds no state.
 */
export function OpeningDetail({ opening }: { opening: PublicOpening }) {
  const t = useTranslations('hiring.careers.job');
  const { min, max } = opening.experience;
  const experience =
    min != null && max != null
      ? t('experienceRange', { min, max })
      : min != null
        ? t('experienceFrom', { min })
        : max != null
          ? t('experienceUpTo', { max })
          : null;
  const hasDescription =
    opening.description.summary || opening.description.responsibilities.length > 0;
  return (
    <article className="flex flex-col gap-8" data-testid="opening-detail">
      <header className="flex flex-col gap-4">
        <h1 className="text-title-1 md:text-display">{opening.title}</h1>
        <ul className="flex flex-wrap gap-2 text-callout text-text-2" aria-label={t('facts')}>
          <li className="inline-flex items-center gap-1.5">
            <Briefcase aria-hidden="true" className="size-4" />
            {opening.department}
          </li>
          <li className="inline-flex items-center gap-1.5">
            <MapPin aria-hidden="true" className="size-4" />
            {opening.location}
          </li>
          <li className="inline-flex items-center gap-1.5">
            <Users aria-hidden="true" className="size-4" />
            {t(`type.${opening.employmentType}`)}
          </li>
          {experience && (
            <li className="inline-flex items-center gap-1.5">
              <Calendar aria-hidden="true" className="size-4" />
              {experience}
            </li>
          )}
        </ul>
        {opening.pay && (
          <p>
            <Badge tone="accent">{t('pay', { amount: opening.pay })}</Badge>
          </p>
        )}
      </header>

      <p className="text-headline font-normal text-text-2">{opening.summary}</p>

      {hasDescription && (
        <section aria-labelledby="about-role" className="flex flex-col gap-3">
          <h2 id="about-role" className="text-title-2">
            {t('about')}
          </h2>
          {opening.description.summary && (
            <p className="text-body">{opening.description.summary}</p>
          )}
          {opening.description.responsibilities.length > 0 && (
            <ul className="list-disc space-y-1.5 pl-5 text-body">
              {opening.description.responsibilities.map((line, i) => (
                <li key={`${i}-${line}`}>{line}</li>
              ))}
            </ul>
          )}
        </section>
      )}

      {(opening.keyRequirements.length > 0 || opening.description.requirements) && (
        <section aria-labelledby="bring" className="flex flex-col gap-3">
          <h2 id="bring" className="text-title-2">
            {t('bring')}
          </h2>
          {opening.keyRequirements.length > 0 && (
            <ul className="list-disc space-y-1.5 pl-5 text-body">
              {opening.keyRequirements.map((line, i) => (
                <li key={`${i}-${line}`}>{line}</li>
              ))}
            </ul>
          )}
          {opening.description.requirements && (
            <p className="text-body text-text-2">{opening.description.requirements}</p>
          )}
        </section>
      )}

      {opening.closesOn && (
        <p className="text-callout text-text-2">
          {t('closes', { date: formatDate(opening.closesOn) })}
        </p>
      )}
    </article>
  );
}
