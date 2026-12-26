'use client';

import { cn } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import type { RouterOutputs } from './hooks';

export type MusterView = RouterOutputs['muster']['preview'];

/** The muster as it will be written: header, parameter block, legend and the grid. */
export function MusterSheet({
  view,
  onRow,
}: {
  view: MusterView;
  /** Opens the free values of a row's person. */
  onRow?: (index: number) => void;
}) {
  const t = useTranslations('statutory.muster');
  const doc = view.document;
  return (
    <div className="flex flex-col gap-3" data-testid="muster-sheet">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-title-3">{doc.entityName}</p>
          {doc.titleLines.map((line) => (
            <p key={line} className="text-callout">
              {line}
            </p>
          ))}
        </div>
        <dl className="text-right text-caption text-text-2" data-testid="muster-control">
          {doc.documentNumber && <div>{t('documentNumber', { value: doc.documentNumber })}</div>}
          {doc.revisionNumber && <div>{t('revisionNumber', { value: doc.revisionNumber })}</div>}
        </dl>
      </div>
      <dl
        className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-callout"
        data-testid="muster-parameters"
      >
        {doc.parameters.map((p) => (
          <div key={p.label} className="contents">
            <dt className="text-text-2">{p.label}</dt>
            <dd className="num">{p.value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-caption text-text-2">
        {doc.legendHeading && <span className="font-medium text-text">{doc.legendHeading}</span>}
        <ul className="contents" data-testid="muster-legend">
          {doc.legend.map((entry) => (
            <li key={entry.code}>
              <span className="font-medium text-text">{entry.code}</span> = {entry.name}
            </li>
          ))}
        </ul>
      </div>
      <div
        role="region"
        aria-label={t('gridLabel')}
        tabIndex={0}
        className="max-h-[70vh] overflow-auto rounded-card border border-border bg-surface shadow-card outline-none focus-visible:ring-3 focus-visible:ring-accent"
      >
        <table className="w-max min-w-full border-collapse text-caption" data-testid="muster-grid">
          <thead>
            <tr className="bg-surface-2">
              {doc.headings.map((heading, i) => (
                <th
                  key={i}
                  scope="col"
                  className="sticky top-0 border-b border-border bg-surface-2 px-2 py-2 text-left text-text-2"
                >
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {doc.rows.map((row, r) => (
              <tr key={view.personIds[r]} className="border-t border-border">
                {row.map((value, i) => (
                  <td
                    key={i}
                    className={cn(
                      'px-2 py-1',
                      doc.kinds[i] === 'number' && 'num text-right',
                      doc.kinds[i] === 'day' && 'text-center',
                    )}
                  >
                    {onRow && i === 0 ? (
                      <button
                        type="button"
                        onClick={() => onRow(r)}
                        aria-label={`${t('editRow', { row: r + 1 })}: ${value}`}
                        data-testid="muster-row"
                        className="rounded-control px-2 text-accent-ink underline outline-none focus-visible:ring-3 focus-visible:ring-accent"
                      >
                        {value}
                      </button>
                    ) : (
                      value
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
