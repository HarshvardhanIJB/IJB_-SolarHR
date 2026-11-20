'use client';

import { useTranslations } from 'next-intl';
import type { FieldIssue } from './hooks';

/** The headline of an issue by its code, with the engine's detail underneath (never alone). */
export function IssueText({ issue }: { issue: FieldIssue }) {
  const t = useTranslations('rules.issues');
  const key = issue.code.startsWith('formula.')
    ? `formula.${issue.code.slice(8)}`
    : issue.code.replace('.', '_');
  const headline = t.has(key as never)
    ? t(key as never, { ...(issue.params ?? {}) } as never)
    : t(issue.code.startsWith('formula.') ? 'formula.other' : 'other');
  return (
    <span className="flex flex-col">
      <span className="font-medium">
        {issue.line ? `${t('position', { line: issue.line, column: issue.column ?? 1 })} · ` : ''}
        {headline}
        {issue.path ? <span className="font-normal text-text-2"> · {issue.path}</span> : null}
      </span>
      <span className="text-caption text-text-2">{issue.message}</span>
    </span>
  );
}

/** Problems against one field, listed under it (alert so a screen reader hears them). */
export function FieldIssues({ issues, field }: { issues: FieldIssue[]; field: string }) {
  const mine = issues.filter((i) => i.field === field);
  if (mine.length === 0) return null;
  return (
    <ul
      id={`issues-${field}`}
      role="alert"
      className="flex flex-col gap-1.5 rounded-control bg-negative-soft px-3 py-2 text-callout text-negative-ink"
    >
      {mine.map((issue, i) => (
        <li key={i}>
          <IssueText issue={issue} />
        </li>
      ))}
    </ul>
  );
}
