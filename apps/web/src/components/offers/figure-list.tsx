'use client';

import { Badge, formatDate } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { Fragment } from 'react';
import { loose, rupees, type Figure, type LooseT } from './hooks';

/** The proposal's value beside a typed figure, in words. */
function proposalText(t: LooseT, proposal: NonNullable<Figure['proposal']>): string {
  const { term, value } = proposal;
  const shown =
    term === 'annualPay' || term === 'monthlyPay'
      ? rupees(value)
      : term === 'joining' || term === 'validity'
        ? formatDate(value)
        : value === ''
          ? t('policy')
          : t(term === 'notice' ? 'days' : 'months', { count: Number(value) });
  return t(`term.${term}`, { value: shown });
}

/** A paragraph with its figures marked where they stand. */
function Marked({ paragraph, figures }: { paragraph: string; figures: readonly Figure[] }) {
  let at = 0;
  return (
    <p className="whitespace-pre-line text-callout">
      {figures.map((f, i) => {
        const before = paragraph.slice(at, f.start);
        at = f.end;
        return (
          <Fragment key={i}>
            {before}
            <mark className="rounded-sm bg-surface-3 px-0.5 font-semibold text-text">{f.text}</mark>
          </Fragment>
        );
      })}
      {paragraph.slice(at)}
    </p>
  );
}

/**
 * Every figure typed into a reworded letter, marked in its paragraph and set beside the proposal's
 * value of the nearest kind. Nothing here blocks anything: the reader decides.
 */
export function FigureList({ figures }: { figures: readonly Figure[] }) {
  const t = loose(useTranslations('offers.figures'));
  if (figures.length === 0) return null;
  // By position, not by words: two paragraphs typed alike are two places in the letter.
  const paragraphs = [...new Set(figures.map((f) => f.paragraphNo))];
  return (
    <section aria-label={t('title')} className="flex flex-col gap-2" data-testid="typed-figures">
      <h4 className="text-callout font-medium">{t('count', { count: figures.length })}</h4>
      {paragraphs.map((paragraphNo) => {
        const here = figures.filter((f) => f.paragraphNo === paragraphNo);
        return (
          <div key={paragraphNo} className="rounded-control border border-border px-3 py-2">
            <Marked paragraph={here[0]!.paragraph} figures={here} />
            <ul className="mt-2 flex flex-col gap-1">
              {here.map((f, i) => (
                <li key={i} className="flex flex-wrap items-center gap-2 text-caption text-text-2">
                  <span className="num font-medium text-text">{f.text}</span>
                  {f.proposal && <span>{proposalText(t, f.proposal)}</span>}
                  {f.differs && <Badge tone="warning">{t('differs')}</Badge>}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}
