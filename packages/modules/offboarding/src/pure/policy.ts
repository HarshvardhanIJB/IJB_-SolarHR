import type { LookupValue } from '@solarhr/rules';

/*
 * Reading the `offboarding_policy` pack's two tables (pure). Both are lookups keyed by an item and
 * an attribute, so the rules studio edits them as ordinary tables:
 *
 *   clearance_items      [item, department|label|sign_off|order] → text
 *   interview_questions  [question, text|kind|order]             → text
 *
 * The checklist names, per item, the permission whose holder signs it off; the item `assets` is the
 * asset register's own clearance (WP-55) and names none.
 */

export interface ChecklistItem {
  key: string;
  department: string;
  label: string;
  /** Null for the assets item. */
  signOff: string | null;
  order: number;
}

export interface InterviewQuestion {
  key: string;
  text: string;
  kind: 'text' | 'rating' | 'yes_no';
  order: number;
}

function grouped(table: LookupValue): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const row of table.rows) {
    const [key, attribute] = row.keys;
    if (!key || !attribute) continue;
    const entry = out.get(key) ?? new Map<string, string>();
    entry.set(attribute, row.value);
    out.set(key, entry);
  }
  return out;
}

const orderOf = (value: string | undefined) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 999;
};

export class PolicyShapeError extends Error {
  constructor(readonly item: string) {
    super(`offboarding_policy: item "${item}" is incomplete or names an unknown permission`);
  }
}

export function parseChecklist(
  table: LookupValue,
  allowedPermissions: readonly string[],
  assetsKey: string,
): ChecklistItem[] {
  const items: ChecklistItem[] = [];
  for (const [key, attrs] of grouped(table)) {
    const department = attrs.get('department')?.trim();
    const label = attrs.get('label')?.trim();
    const signOff = attrs.get('sign_off')?.trim() || null;
    if (!department || !label) throw new PolicyShapeError(key);
    if (key === assetsKey) {
      items.push({ key, department, label, signOff: null, order: orderOf(attrs.get('order')) });
      continue;
    }
    if (!signOff || !allowedPermissions.includes(signOff)) throw new PolicyShapeError(key);
    items.push({ key, department, label, signOff, order: orderOf(attrs.get('order')) });
  }
  return items.sort((a, b) => a.order - b.order || a.key.localeCompare(b.key));
}

export function parseQuestions(table: LookupValue): InterviewQuestion[] {
  const out: InterviewQuestion[] = [];
  for (const [key, attrs] of grouped(table)) {
    const text = attrs.get('text')?.trim();
    const kind = (attrs.get('kind')?.trim() || 'text') as InterviewQuestion['kind'];
    if (!text || !['text', 'rating', 'yes_no'].includes(kind)) throw new PolicyShapeError(key);
    out.push({ key, text, kind, order: orderOf(attrs.get('order')) });
  }
  return out.sort((a, b) => a.order - b.order || a.key.localeCompare(b.key));
}

/** One answer per question, of the question's kind; unknown keys are refused. */
export function answersProblem(
  questions: readonly InterviewQuestion[],
  answers: Record<string, string>,
): string | null {
  for (const key of Object.keys(answers))
    if (!questions.some((q) => q.key === key)) return 'unknownQuestion';
  for (const q of questions) {
    const a = answers[q.key]?.trim() ?? '';
    if (!a) return 'answerAll';
    if (q.kind === 'rating' && !/^[1-5]$/.test(a)) return 'badRating';
    if (q.kind === 'yes_no' && !['yes', 'no'].includes(a)) return 'badYesNo';
    if (a.length > 2000) return 'tooLong';
  }
  return null;
}
