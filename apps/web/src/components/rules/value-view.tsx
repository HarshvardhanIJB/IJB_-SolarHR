'use client';

import { Badge, formatDate, formatMoney } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import type { FieldState } from './hooks';

type Value = FieldState['value'];

const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const monthName = (m: number) =>
  new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: 'UTC' }).format(
    new Date(Date.UTC(2000, m - 1, 1)),
  );

/** Plain digits of a percent string, trimmed ("12.00" stays "12.00": the stored text is shown). */
const percent = (text: string) => `${text}%`;

/** Money in a table cell or a scalar, from integer paise text (never a float). */
export const rupees = (paise: string) => formatMoney(BigInt(paise));

function scalar(
  kind: 'money' | 'rate' | 'count' | 'text' | 'boolean',
  text: string,
  yes: string,
  no: string,
) {
  switch (kind) {
    case 'money':
      return <span className="num">{rupees(text)}</span>;
    case 'rate':
      return <span className="num">{percent(text)}</span>;
    case 'boolean':
      return text === 'true' ? yes : no;
    default:
      return <span className="num">{text}</span>;
  }
}

/** Tokens of a formula for display: functions, rule references, numbers, keywords and operators. */
const TOKEN =
  /(₹\s*[\d,]+(?:\.\d+)?|\d+(?:\.\d+)?%?|"[^"]*"|\b(?:and|or|not|in|true|false)\b|[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*|[a-z_][a-z0-9_]*(?=\s*\()|[a-z_][a-z0-9_]*|==|!=|<=|>=|[+\-*/<>(),[\]])/gi;

export function FormulaView({ source, className }: { source: string; className?: string }) {
  const parts: { text: string; kind: string }[] = [];
  let last = 0;
  for (const m of source.matchAll(TOKEN)) {
    const at = m.index ?? 0;
    if (at > last) parts.push({ text: source.slice(last, at), kind: 'space' });
    const text = m[0];
    let kind = 'name';
    if (/^[₹\d"]/.test(text)) kind = 'number';
    else if (/^(and|or|not|in|true|false)$/i.test(text)) kind = 'keyword';
    else if (/^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/i.test(text)) kind = 'rule';
    else if (
      /^[a-z_][a-z0-9_]*$/i.test(text) &&
      source
        .slice(at + text.length)
        .trimStart()
        .startsWith('(')
    )
      kind = 'function';
    else if (/^[^a-z_]/i.test(text)) kind = 'operator';
    parts.push({ text, kind });
    last = at + text.length;
  }
  if (last < source.length) parts.push({ text: source.slice(last), kind: 'space' });
  const cls: Record<string, string> = {
    number: 'text-positive-ink',
    keyword: 'text-warning-ink',
    rule: 'text-accent-ink',
    function: 'text-accent-ink font-medium',
    operator: 'text-text-2',
    name: 'text-text',
    space: '',
  };
  return (
    <code
      className={
        'block whitespace-pre-wrap [overflow-wrap:anywhere] rounded-control bg-surface-2 px-3 py-2 font-mono text-callout ' +
        (className ?? '')
      }
    >
      {parts.map((p, i) => (
        <span key={i} className={cls[p.kind]}>
          {p.text}
        </span>
      ))}
    </code>
  );
}

const th = 'px-3 py-2 text-left text-caption font-medium text-text-2';
const td = 'px-3 py-2 align-top text-callout';

function Table({
  caption,
  head,
  children,
}: {
  caption: string;
  head: string[];
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)]">
      <div className="overflow-x-auto rounded-control border border-border">
        <table className="w-full min-w-[280px] border-collapse">
          <caption className="sr-only">{caption}</caption>
          <thead className="bg-surface-2">
            <tr>
              {head.map((h) => (
                <th key={h} scope="col" className={th}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">{children}</tbody>
        </table>
      </div>
    </div>
  );
}

/** A field value formatted by its kind: money, rate, tables, calendar, formula with syntax colours. */
export function ValueView({ value, label }: { value: Value; label: string }) {
  const t = useTranslations('rules.value');
  switch (value.kind) {
    case 'money':
      return <span className="num text-title-2">{rupees(value.paise)}</span>;
    case 'rate':
      return <span className="num text-title-2">{percent(value.percent)}</span>;
    case 'count':
      return <span className="num text-title-2">{value.value}</span>;
    case 'date':
      return <span className="num text-title-2">{formatDate(value.value)}</span>;
    case 'text':
      return <span className="text-body">{value.value || '—'}</span>;
    case 'boolean':
      return (
        <Badge tone={value.value ? 'positive' : 'neutral'}>
          {value.value ? t('yes') : t('no')}
        </Badge>
      );
    case 'slabs': {
      const money = value.result === 'money';
      return (
        <Table
          caption={t('slabsCaption', { label })}
          head={[t('upTo'), money ? t('amount') : t('rate'), t('overrides')]}
        >
          {value.rows.map((row, i) => (
            <tr key={i}>
              <td className={td}>
                {row.upTo === null ? (
                  <span className="text-text-2">{t('noLimit')}</span>
                ) : (
                  <span className="num">
                    {value.basis === 'money' ? rupees(row.upTo) : row.upTo}
                  </span>
                )}
              </td>
              <td className={td}>
                <span className="num">{money ? rupees(row.value) : percent(row.value)}</span>
              </td>
              <td className={td}>
                {row.monthOverrides && row.monthOverrides.length > 0 ? (
                  <span className="num">
                    {row.monthOverrides
                      .map(
                        (o) =>
                          `${monthName(o.month)} ${money ? rupees(o.value) : percent(o.value)}`,
                      )
                      .join(', ')}
                  </span>
                ) : (
                  <span className="text-text-2">—</span>
                )}
              </td>
            </tr>
          ))}
        </Table>
      );
    }
    case 'lookup':
      return (
        <div className="flex flex-col gap-2">
          <Table caption={t('lookupCaption', { label })} head={[...value.dimensions, t('value')]}>
            {value.rows.map((row, i) => (
              <tr key={i}>
                {row.keys.map((k, j) => (
                  <td key={j} className={td}>
                    {k}
                  </td>
                ))}
                <td className={td}>{scalar(value.result, row.value, t('yes'), t('no'))}</td>
              </tr>
            ))}
            {value.rows.length === 0 && (
              <tr>
                <td className={td} colSpan={value.dimensions.length + 1}>
                  <span className="text-text-2">{t('noRows')}</span>
                </td>
              </tr>
            )}
          </Table>
          {value.default !== undefined && (
            <p className="text-callout text-text-2">
              {t('default')} {scalar(value.result, value.default, t('yes'), t('no'))}
            </p>
          )}
        </div>
      );
    case 'calendar':
      return (
        <Table caption={t('calendarCaption', { label })} head={[t('entry'), t('due'), t('months')]}>
          {value.entries.map((e) => (
            <tr key={e.id}>
              <td className={td}>
                <span className="block">{e.label}</span>
                <span className="block text-caption text-text-2">{e.id}</span>
              </td>
              <td className={td}>
                <span className="num">
                  {t('dueText', { day: String(e.day), offset: e.monthOffset })}
                </span>
                {e.overrides && e.overrides.length > 0 && (
                  <span className="mt-1 block text-caption text-text-2">
                    {e.overrides
                      .map(
                        (o) =>
                          `${monthName(o.month)}: ${t('dueText', { day: String(o.day), offset: o.monthOffset })}`,
                      )
                      .join('; ')}
                  </span>
                )}
              </td>
              <td className={td}>
                <span className="num">
                  {e.months && e.months.length < 12
                    ? e.months.map(monthName).join(', ')
                    : t('everyMonth')}
                </span>
              </td>
            </tr>
          ))}
        </Table>
      );
    case 'formula':
      return <FormulaView source={value.source} />;
    case 'components':
      return (
        <ul className="flex flex-col gap-3">
          {value.components.map((c) => (
            <li key={c.name} className="flex flex-col gap-1.5">
              <p className="text-callout font-medium">
                {c.label ?? c.name} <span className="font-normal text-text-2">({c.name})</span>
              </p>
              <FormulaView source={c.formula} />
              {c.eligibility && (
                <>
                  <p className="text-caption text-text-2">{t('eligibility')}</p>
                  <FormulaView source={c.eligibility} />
                </>
              )}
            </li>
          ))}
          {value.components.length === 0 && (
            <li className="text-callout text-text-2">{t('noRows')}</li>
          )}
        </ul>
      );
  }
}

export { MONTHS, monthName };
