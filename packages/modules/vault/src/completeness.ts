import type { CheckSourceKind, CheckState } from './constants';
import type { Collected, FormEntry, HeldDocument, OnboardingEntry } from './collect';

/*
 * Is what the company expects there? Pure: given one person's records and the checklist for their
 * kind of employment. `visible` holds the document ids the viewer may open; null counts everything
 * held (the overview's totals). A line whose documents the viewer may not open says so and nothing
 * more.
 */

export interface ChecklistRule {
  id: string;
  label: string;
  sourceKind: CheckSourceKind;
  sourceKey: string;
  needsSignature: boolean;
  needsVerification: boolean;
}

export interface CheckLine {
  itemId: string;
  label: string;
  state: CheckState;
}

export const GAP_STATES: readonly CheckState[] = [
  'missing',
  'unsigned',
  'expired',
  'awaiting_verification',
];

interface Records {
  documents: HeldDocument[];
  items: OnboardingEntry[];
  forms: FormEntry[];
}

export function recordsOf(collected: Collected, personId: string): Records {
  return {
    documents: collected.documents.filter((held) => held.personId === personId),
    items: collected.items.filter((item) => item.personId === personId),
    forms: collected.forms.filter((form) => form.personId === personId),
  };
}

const expired = (held: HeldDocument, today: string) =>
  held.document.expiresOn !== null && held.document.expiresOn < today;

/** The state a set of files gives a line, apart from anything a record says about them. */
function filesState(
  candidates: HeldDocument[],
  rule: ChecklistRule,
  today: string,
  visible: ReadonlySet<string> | null,
): CheckState {
  if (candidates.length === 0) return 'missing';
  const pool = visible ? candidates.filter((c) => visible.has(c.document.id)) : candidates;
  if (pool.length === 0) return 'not_visible';
  const current = pool.filter((held) => !expired(held, today));
  if (current.length === 0) return 'expired';
  if (rule.needsSignature && !current.some((held) => held.signed)) return 'unsigned';
  return 'present';
}

function stateOf(
  rule: ChecklistRule,
  records: Records,
  today: string,
  visible: ReadonlySet<string> | null,
): CheckState {
  const active = records.documents.filter((held) => held.document.status === 'active');
  if (rule.sourceKind === 'document_type') {
    const candidates = active.filter((held) => held.type.key === rule.sourceKey);
    return filesState(candidates, rule, today, visible);
  }
  if (rule.sourceKind === 'onboarding_item') {
    const item = records.items.find((entry) => entry.key === rule.sourceKey);
    if (!item || !['submitted', 'accepted'].includes(item.status)) return 'missing';
    const candidates = active.filter((held) => item.documentIds.includes(held.document.id));
    const state = filesState(candidates, rule, today, visible);
    if (state !== 'present') return state;
    return rule.needsVerification && item.status !== 'accepted'
      ? 'awaiting_verification'
      : 'present';
  }
  // The product's own declaration or the company form that stands for it: the signed one counts.
  const entries = records.forms.filter((entry) => entry.kind === rule.sourceKey);
  const form = entries.find((entry) => entry.signState !== 'unsigned') ?? entries[0];
  if (!form || !form.documentId) return 'missing';
  if (rule.needsSignature && form.signState === 'unsigned') return 'unsigned';
  return rule.needsVerification && form.itemStatus !== 'accepted'
    ? 'awaiting_verification'
    : 'present';
}

export function checkFile(
  rules: readonly ChecklistRule[],
  records: Records,
  today: string,
  visible: ReadonlySet<string> | null,
): CheckLine[] {
  return rules.map((rule) => ({
    itemId: rule.id,
    label: rule.label,
    state: stateOf(rule, records, today, visible),
  }));
}

export const gapsIn = (lines: readonly CheckLine[]) =>
  lines.filter((line) => GAP_STATES.includes(line.state)).length;
