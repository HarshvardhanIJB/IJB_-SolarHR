'use client';

import { Badge, Button, DescriptionList, formatDate } from '@solarhr/ui';
import { Eye } from 'lucide-react';
import { useT } from './hooks';

/*
 * The data of a section, read-only, for the desk: the same values the candidate typed, laid out as label and
 * value. Numbers arrive masked; the full value is only available through "show the number" with a reason.
 */

type Rec = Record<string, unknown>;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A value as text: dates as dates, booleans as yes or no, everything else as it is. */
function useFormat() {
  const c = useT('common');
  return (value: unknown): string => {
    if (value === null || value === undefined || value === '') return '—';
    if (typeof value === 'boolean') return value ? c('yes') : c('no');
    if (typeof value === 'string' && ISO.test(value)) return formatDate(value);
    return String(value);
  };
}

const HIDDEN = new Set([
  'id',
  'recordId',
  'form',
  'family',
  'wording',
  'minorAgeYears',
  'regimes',
  'defaultRegime',
  'amountsVisible',
  'asOf',
  'members',
  'esicOnFile',
  'uanOnFile',
]);

function Label({ name }: { name: string }) {
  const f = useT('fields');
  return (
    <>
      {f.has(name)
        ? f(name)
        : name.replace(/([A-Z])/g, ' $1').replace(/^./, (s) => s.toUpperCase())}
    </>
  );
}

function Row({ row }: { row: Rec }) {
  const format = useFormat();
  const items = Object.entries(row)
    .filter(([k, v]) => !HIDDEN.has(k) && !isRec(v) && !Array.isArray(v))
    .map(([k, v]) => ({
      label: <Label name={k} />,
      value: <span className="num break-words">{format(v)}</span>,
    }));
  return <DescriptionList items={items} columns={2} />;
}

/** Renders a section's data: a list of rows, an object of fields, or nested groups. */
export function SectionData({
  data,
  onReveal,
}: {
  data: unknown;
  /** Called with a record id to show a full number (identity and bank only). */
  onReveal?: ((recordId: string) => void) | undefined;
}) {
  const t = useT('desk');
  const format = useFormat();
  if (!isRec(data)) return null;
  const lists = Object.entries(data).filter(([, v]) => Array.isArray(v) && v.every(isRec));
  const groups = Object.entries(data).filter(([k, v]) => isRec(v) && !HIDDEN.has(k));
  const scalars = Object.fromEntries(
    Object.entries(data).filter(([, v]) => !isRec(v) && !Array.isArray(v)),
  );
  return (
    <div className="flex flex-col gap-4" data-testid="section-data">
      {Object.keys(scalars).length > 0 && <Row row={scalars} />}
      {groups.map(([k, v]) => {
        const g = v as Rec;
        // A number: masked value, its state, and a way to see it in full.
        if ('masked' in g) {
          return (
            <div
              key={k}
              className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-card border border-border p-3"
              data-testid={`number-${k}`}
            >
              <div className="min-w-0">
                <p className="text-caption text-text-2">
                  <Label name={k} />
                </p>
                <p className="num break-all text-body font-medium">{String(g.masked)}</p>
                {'expiryDate' in g && (
                  <p className="text-caption text-text-2">
                    {t('validUntil', { date: format(g.expiryDate) })}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2">
                {typeof g.state === 'string' && (
                  <Badge tone={g.state === 'active' ? 'positive' : 'accent'}>
                    {String(g.state)}
                  </Badge>
                )}
                {onReveal && typeof g.recordId === 'string' && (
                  <Button
                    variant="secondary"
                    size="sm"
                    leading={<Eye aria-hidden="true" />}
                    onClick={() => onReveal(String(g.recordId))}
                    data-testid={`reveal-${k}`}
                  >
                    {t('showNumber')}
                  </Button>
                )}
              </div>
            </div>
          );
        }
        if (k === 'numbers') {
          return (
            <div key={k} className="flex flex-col gap-2">
              {Object.entries(g).map(([kind, n]) =>
                isRec(n) ? (
                  <div
                    key={kind}
                    className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-card border border-border p-3"
                    data-testid={`number-${kind}`}
                  >
                    <div className="min-w-0">
                      <p className="text-caption text-text-2">
                        <Label name={kind} />
                      </p>
                      <p className="num break-all text-body font-medium">{String(n.masked)}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge tone={n.state === 'active' ? 'positive' : 'accent'}>
                        {String(n.state)}
                      </Badge>
                      {onReveal && typeof n.recordId === 'string' && (
                        <Button
                          variant="secondary"
                          size="sm"
                          leading={<Eye aria-hidden="true" />}
                          onClick={() => onReveal(String(n.recordId))}
                          data-testid={`reveal-${kind}`}
                        >
                          {t('showNumber')}
                        </Button>
                      )}
                    </div>
                  </div>
                ) : null,
              )}
            </div>
          );
        }
        return (
          <div key={k} className="flex flex-col gap-2">
            <p className="text-callout font-medium">
              <Label name={k} />
            </p>
            <Row row={g} />
          </div>
        );
      })}
      {lists.map(([k, v]) => (
        <div key={k} className="flex flex-col gap-3">
          {(v as Rec[]).length === 0 ? (
            <p className="text-callout text-text-2">{t('emptyList')}</p>
          ) : (
            (v as Rec[]).map((row, i) => (
              <div key={i} className="rounded-card border border-border p-3">
                <Row row={row} />
              </div>
            ))
          )}
        </div>
      ))}
    </div>
  );
}
