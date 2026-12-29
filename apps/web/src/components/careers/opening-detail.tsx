import { formatDate } from '@solarhr/ui';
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
  const facts = [
    { key: 'department', value: opening.department },
    { key: 'location', value: opening.location },
    { key: 'type', value: t(`type.${opening.employmentType}`) },
    { key: 'experience', value: experience },
    { key: 'pay', value: opening.pay },
    { key: 'closes', value: opening.closesOn ? formatDate(opening.closesOn) : null },
  ] as const;
  const hasDescription =
    opening.description.summary || opening.description.responsibilities.length > 0;
  return (
    <article className="flex flex-col gap-8" data-testid="opening-detail">
      <header className="flex flex-col gap-3">
        <h1 className="text-balance text-title-1 md:text-display">{opening.title}</h1>
        <p className="text-headline font-normal text-text-2">{opening.summary}</p>
      </header>

      <section aria-label={t('facts')} className="border-y border-border py-5">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3">
          {facts.map(
            (fact) =>
              fact.value && (
                <div key={fact.key} className="min-w-0">
                  <dt className="text-callout text-text-2">{t(`fact.${fact.key}`)}</dt>
                  <dd className="num break-words text-body font-medium">{fact.value}</dd>
                </div>
              ),
          )}
        </dl>
      </section>

      {hasDescription && (
        <section aria-labelledby="about-role" className="flex flex-col gap-3">
          <h2 id="about-role" className="text-title-2">
            {t('about')}
          </h2>
          {opening.description.summary && (
            <p className="text-body">{opening.description.summary}</p>
          )}
          {opening.description.responsibilities.length > 0 && (
            <ul className="list-disc space-y-2 pl-5 text-body">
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
            <ul className="list-disc space-y-2 pl-5 text-body">
              {opening.keyRequirements.map((line, i) => (
                <li key={`${i}-${line}`}>{line}</li>
              ))}
            </ul>
          )}
          {opening.description.requirements && (
            <p className="text-body">{opening.description.requirements}</p>
          )}
        </section>
      )}
    </article>
  );
}
