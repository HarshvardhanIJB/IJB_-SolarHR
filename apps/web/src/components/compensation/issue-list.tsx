'use client';

import { Badge } from '@solarhr/ui';
import { STATE_SCOPED_PACKS } from '@solarhr/module-compensation/client';
import { useTranslations } from 'next-intl';
import { loose } from './hooks';

export interface EngineIssue {
  code: string;
  severity?: 'warning' | 'blocking' | undefined;
  params: Record<string, string>;
}

const humanise = (key: string) => key.replace(/[:_]/g, ' ');

/** The name of a rule pack (a regime selector reads "regime of …"). */
export function usePackLabel() {
  const t = loose(useTranslations('compensation.packs'));
  return (key: string) => {
    const regime = key.endsWith(':regime');
    const base = regime ? key.slice(0, -':regime'.length) : key;
    const label = t.has(base) ? t(base) : humanise(base);
    return regime ? t('regimeOf', { pack: label }) : label;
  };
}

/** One issue: a translated sentence first, the stable code (and version) as secondary detail. */
export function IssueLine({ issue }: { issue: EngineIssue }) {
  const t = loose(useTranslations('compensation.issueText'));
  const packLabel = usePackLabel();
  const { code, params } = issue;
  const pack = params.pack ? packLabel(params.pack) : '';
  const values = {
    pack,
    date: params.date ?? '',
    state: params.state ?? '',
    zone: params.zone ?? '',
  };
  const sentence = t.has(code)
    ? t(code === 'NO_RULE' && params.state ? 'NO_RULE_STATE' : code, values)
    : code;
  const detail = [code, params.versionId, params.pack && `pack ${params.pack}`]
    .filter(Boolean)
    .join(' · ');
  return (
    <span className="flex min-w-0 flex-col break-words">
      <span className="font-medium">{sentence}</span>
      <span className="font-mono text-caption break-all text-text-2">{detail}</span>
    </span>
  );
}

/**
 * The engine's issues, as it reports them but grouped for reading: rules that are not verified are
 * one line with a count that opens to the list; rules that need a state are a quiet hint until a
 * state is chosen; everything else is a sentence per issue. `state` is the work state of the
 * calculation, or null when none was chosen (an issue may carry its own `state` parameter).
 */
export function IssueList({
  issues,
  state,
  testId,
}: {
  issues: EngineIssue[];
  state: string | null;
  testId?: string;
}) {
  const t = useTranslations('compensation.issueList');
  const tb = useTranslations('compensation.breakdown');
  const packLabel = usePackLabel();
  const stateOf = (i: EngineIssue) => (i.params.state ?? state ?? '') || null;
  const needsState = issues.filter(
    (i) =>
      i.code === 'NO_RULE' &&
      !stateOf(i) &&
      (STATE_SCOPED_PACKS as readonly string[]).includes(i.params.pack ?? ''),
  );
  const unverified = issues.filter((i) => i.code === 'RULE_UNVERIFIED');
  const unverifiedUnique = [
    ...new Map(unverified.map((i) => [i.params.versionId ?? i.params.pack, i])).values(),
  ];
  const rest = issues.filter((i) => !needsState.includes(i) && i.code !== 'RULE_UNVERIFIED');
  if (issues.length === 0) return null;
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      {needsState.length > 0 && (
        <p className="text-callout text-text-2" data-testid="state-hint">
          {t('chooseState')}
        </p>
      )}
      {unverifiedUnique.length > 0 && (
        <details
          className="rounded-control border border-border p-2 text-callout"
          data-testid="unverified-rules"
        >
          <summary className="cursor-pointer font-medium">
            {t('unverified', { count: unverifiedUnique.length })}
          </summary>
          <ul className="mt-2 flex flex-col gap-2">
            {unverifiedUnique.map((i, n) => (
              <li key={n} className="flex min-w-0 flex-col break-words">
                <span>{packLabel(i.params.pack ?? '')}</span>
                <span className="font-mono text-caption break-all text-text-2">
                  {[i.code, i.params.versionId].filter(Boolean).join(' · ')}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {rest.length > 0 && (
        <ul className="flex flex-col gap-2">
          {rest.map((i, n) => (
            <li
              key={n}
              className="flex items-start gap-2 rounded-control border border-border p-2 text-callout"
            >
              {i.severity && (
                <Badge tone={i.severity === 'blocking' ? 'negative' : 'warning'}>
                  {tb(`severity.${i.severity}`)}
                </Badge>
              )}
              <IssueLine issue={i} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
