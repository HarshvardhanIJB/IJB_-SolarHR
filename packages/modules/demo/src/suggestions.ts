import { getEnv, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { and, desc, eq, isNotNull, isNull } from '@solarhr/db/orm';
import { demoSuggestions } from '@solarhr/db';
import { roleDisplayName } from './labels';
import { suggestionsResource, SUGGESTION_AUDIT } from './resources';

export { roleDisplayName };

export const MAX_SUGGESTION_LENGTH = 2000;
export const MAX_PAGE_PATH_LENGTH = 300;

export type SuggestionRow = typeof demoSuggestions.$inferSelect;
export interface SuggestionFilter {
  /** Exact page path (as recorded). */
  pagePath?: string | undefined;
  status?: 'new' | 'noted' | undefined;
}

/** Nothing of the suggestion box exists unless the deployment switched demo mode on. */
export function requireDemoMode(): void {
  if (!getEnv().DEMO_MODE) throw new NotFoundError('errors.demo.notAvailable');
}

/** A same-site path (with query) for the record: no scheme or host, no control characters, bounded. */
export function normalisePagePath(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').split('#', 1)[0] ?? '';
  if (!cleaned.startsWith('/') || cleaned.startsWith('//')) {
    throw new ValidationError('errors.demo.suggestion.badPage');
  }
  return cleaned.slice(0, MAX_PAGE_PATH_LENGTH);
}

/**
 * Records a suggestion for the signed-in person: the text they typed, the page they were on, their
 * role and the time (recorded here, never taken from the client).
 */
export async function createSuggestion(
  s: ScopedSession,
  input: { pagePath: string; text: string },
): Promise<{ id: string }> {
  requireDemoMode();
  const userId = s.actor.userId;
  if (s.actor.kind !== 'user' || !userId) throw new NotFoundError('errors.demo.notAvailable');
  const text = input.text.trim();
  if (text.length === 0) throw new ValidationError('errors.demo.suggestion.empty');
  if (text.length > MAX_SUGGESTION_LENGTH)
    throw new ValidationError('errors.demo.suggestion.tooLong');
  const pagePath = normalisePagePath(input.pagePath);
  const roleKey =
    s.actor.grants.find((grant) => grant.roleKey !== 'system')?.roleKey ??
    s.actor.userType ??
    'unknown';
  const [row] = await s.tx
    .insert(demoSuggestions)
    .values({ orgId: s.actor.orgId, pagePath, roleKey, body: text, createdBy: userId })
    .returning({ id: demoSuggestions.id });
  if (!row) throw new Error('Suggestion was not saved');
  await s.audit({
    action: 'demo.suggestion.create',
    entityType: SUGGESTION_AUDIT,
    entityId: row.id,
    after: { pagePath, roleKey },
  });
  return { id: row.id };
}

/** Newest first, optionally for one page or one status. Needs `demo.suggestion.read`. */
export async function listSuggestions(
  s: ScopedSession,
  filter: SuggestionFilter = {},
): Promise<SuggestionRow[]> {
  requireDemoMode();
  const conditions = [
    filter.pagePath ? eq(demoSuggestions.pagePath, filter.pagePath) : undefined,
    filter.status === 'noted' ? isNotNull(demoSuggestions.notedAt) : undefined,
    filter.status === 'new' ? isNull(demoSuggestions.notedAt) : undefined,
  ].filter((c) => c !== undefined);
  return s.list(suggestionsResource, {
    where: conditions.length ? and(...conditions) : undefined,
    orderBy: [desc(demoSuggestions.createdAt), desc(demoSuggestions.id)],
  });
}

/** Every page that has at least one suggestion, with its count (for the page filter). */
export async function listSuggestionPages(
  s: ScopedSession,
): Promise<{ pagePath: string; count: number }[]> {
  const rows = await listSuggestions(s);
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.pagePath, (counts.get(row.pagePath) ?? 0) + 1);
  return [...counts]
    .map(([pagePath, count]) => ({ pagePath, count }))
    .sort((a, b) => b.count - a.count || a.pagePath.localeCompare(b.pagePath));
}

/** Marks a suggestion as noted by the person acting. Needs `demo.suggestion.manage`. */
export async function markSuggestionNoted(s: ScopedSession, id: string): Promise<SuggestionRow> {
  requireDemoMode();
  const current = await s.get(suggestionsResource, id);
  if (current.notedAt) return current;
  return s.update(suggestionsResource, id, { notedAt: new Date(), notedBy: s.actor.userId });
}

/** Byte order mark: tells Excel the file is UTF-8. */
const BOM = String.fromCharCode(0xfeff);

function csvCell(value: string): string {
  // A spreadsheet runs a cell that starts with = + - @ as a formula: make it text.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** The suggestions as CSV (UTF-8, one row each), same filter as the list. Needs `demo.suggestion.read`. */
export async function exportSuggestionsCsv(
  s: ScopedSession,
  filter: SuggestionFilter = {},
): Promise<string> {
  const rows = await listSuggestions(s, filter);
  const lines = [
    ['When (UTC)', 'Page', 'Role', 'Suggestion', 'Noted'].map(csvCell).join(','),
    ...rows.map((row) =>
      [
        row.createdAt.toISOString(),
        row.pagePath,
        roleDisplayName(row.roleKey),
        row.body,
        row.notedAt ? row.notedAt.toISOString() : '',
      ]
        .map(csvCell)
        .join(','),
    ),
  ];
  return `${BOM}${lines.join('\r\n')}\r\n`;
}
