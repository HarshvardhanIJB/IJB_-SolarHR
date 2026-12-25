'use client';

import { Banner } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { loose, type Figure } from './hooks';

/** The figures typed into a reworded letter: those that stop it first, then those to check. */
export function FigureList({ figures }: { figures: readonly Figure[] }) {
  const t = loose(useTranslations('offers.figures'));
  const groups = [
    { verdict: 'refused', tone: 'negative' },
    { verdict: 'flagged', tone: 'warning' },
  ] as const;
  return (
    <>
      {groups.map(({ verdict, tone }) => {
        const found = figures.filter((f) => f.verdict === verdict);
        if (found.length === 0) return null;
        return (
          <Banner key={verdict} tone={tone} title={t(`title.${verdict}`, { count: found.length })}>
            <ul className="mt-1 list-disc pl-5" data-testid={`figures-${verdict}`}>
              {found.map((f, i) => (
                <li key={i}>
                  <span className="font-medium">{f.text}</span>
                  {f.about ? ` (${t(`about.${f.about}`)})` : ''}: “{f.sentence}”
                </li>
              ))}
            </ul>
          </Banner>
        );
      })}
    </>
  );
}
