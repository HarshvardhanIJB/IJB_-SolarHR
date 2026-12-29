'use client';

import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, cn } from '@solarhr/ui';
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
          <p className="text-headline">{doc.entityName}</p>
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
      <Table label={t('gridLabel')} maxHeight="70vh" density="compact" data-testid="muster-grid">
        <TableHead>
          <TableRow>
            {doc.headings.map((heading, i) => (
              <TableHeaderCell
                key={i}
                align={doc.kinds[i] === 'number' ? 'right' : 'left'}
                className={cn('px-2', doc.kinds[i] === 'day' && 'text-center')}
              >
                {heading}
              </TableHeaderCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {doc.rows.map((row, r) => (
            <TableRow key={view.personIds[r]}>
              {row.map((value, i) => (
                <TableCell
                  key={i}
                  align={doc.kinds[i] === 'number' ? 'right' : 'left'}
                  className={cn('px-2 text-caption', doc.kinds[i] === 'day' && 'text-center')}
                >
                  {onRow && i === 0 ? (
                    <button
                      type="button"
                      onClick={() => onRow(r)}
                      aria-label={`${t('editRow', { row: r + 1 })}: ${value}`}
                      data-testid="muster-row"
                      className="rounded-control px-2 text-accent-ink underline focus-ring"
                    >
                      {value}
                    </button>
                  ) : (
                    value
                  )}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
