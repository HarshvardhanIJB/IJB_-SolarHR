import type { ItemState } from './state';

/*
 * The guided steps of the candidate's flow (ONB-01) and the sections of data each holds. Documents
 * of the checklist sit in the `documents` step. The list of sections is code (what the product
 * collects); which of them apply to a case and which documents are asked for is data.
 */

export const STEPS = [
  'about',
  'contact',
  'family',
  'background',
  'documents',
  'identity',
  'declarations',
  'statutory',
  'tax',
  'insurance',
  'review',
] as const;
export type StepKey = (typeof STEPS)[number];

export const SECTION_KEYS = [
  'personal',
  'address',
  'emergency',
  'family',
  'education',
  'experience',
  'references',
  'identity',
  'bank',
  'declarations',
  'consents',
  'pf_declaration',
  'pf_nomination',
  'gratuity_nomination',
  'esi_declaration',
  'tax',
  'insurance',
] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];

export interface SectionDef {
  key: SectionKey;
  step: StepKey;
  /** Whether HR decides it. Consents are recorded, not decided. */
  needsReview: boolean;
  /** Holds sealed values and goes through the people module's approvals (identity numbers, bank). */
  sealed: boolean;
  /** A statutory form the candidate signs. */
  form: boolean;
  /** The section only applies once a fact is known. */
  when?: 'esi' | 'experienced';
}

export const SECTIONS: readonly SectionDef[] = [
  { key: 'personal', step: 'about', needsReview: true, sealed: false, form: false },
  { key: 'address', step: 'contact', needsReview: true, sealed: false, form: false },
  { key: 'emergency', step: 'contact', needsReview: true, sealed: false, form: false },
  { key: 'family', step: 'family', needsReview: true, sealed: false, form: false },
  { key: 'education', step: 'background', needsReview: true, sealed: false, form: false },
  {
    key: 'experience',
    step: 'background',
    needsReview: true,
    sealed: false,
    form: false,
    when: 'experienced',
  },
  { key: 'references', step: 'background', needsReview: true, sealed: false, form: false },
  { key: 'identity', step: 'identity', needsReview: true, sealed: true, form: false },
  { key: 'bank', step: 'identity', needsReview: true, sealed: true, form: false },
  { key: 'declarations', step: 'declarations', needsReview: true, sealed: false, form: false },
  { key: 'consents', step: 'declarations', needsReview: false, sealed: false, form: false },
  { key: 'pf_declaration', step: 'statutory', needsReview: true, sealed: false, form: true },
  { key: 'pf_nomination', step: 'statutory', needsReview: true, sealed: false, form: true },
  { key: 'gratuity_nomination', step: 'statutory', needsReview: true, sealed: false, form: true },
  {
    key: 'esi_declaration',
    step: 'statutory',
    needsReview: true,
    sealed: false,
    form: true,
    when: 'esi',
  },
  { key: 'tax', step: 'tax', needsReview: true, sealed: true, form: false },
  { key: 'insurance', step: 'insurance', needsReview: true, sealed: false, form: false },
];

export const sectionDef = (key: string): SectionDef | undefined =>
  SECTIONS.find((s) => s.key === key);

export interface SectionFacts {
  esiApplies: boolean;
  /** Null until the candidate says. */
  firstJob: boolean | null;
}

/** Whether a section is part of a case with these facts (`unknown` waits for the candidate's answer). */
export function sectionApplies(
  def: SectionDef,
  facts: SectionFacts,
): 'applies' | 'not' | 'unknown' {
  if (def.when === 'esi') return facts.esiApplies ? 'applies' : 'not';
  if (def.when === 'experienced') {
    if (facts.firstJob === null) return 'unknown';
    return facts.firstJob ? 'not' : 'applies';
  }
  return 'applies';
}

export type StepStatus = 'not_started' | 'in_progress' | 'submitted' | 'done' | 'needs_attention';

/** One step's status from the statuses of its items: sent-back items need attention first. */
export function stepStatus(
  items: readonly { status: ItemState; mandatory: boolean }[],
): StepStatus {
  const counted = items.filter((i) => i.mandatory || i.status !== 'not_started');
  if (counted.length === 0) return 'done';
  if (counted.some((i) => i.status === 'rejected')) return 'needs_attention';
  if (counted.every((i) => i.status === 'accepted' || i.status === 'to_follow')) return 'done';
  if (
    counted.every(
      (i) => i.status === 'submitted' || i.status === 'accepted' || i.status === 'to_follow',
    )
  )
    return 'submitted';
  if (counted.every((i) => i.status === 'not_started')) return 'not_started';
  return 'in_progress';
}

/** Where a candidate should land: the first step that still needs them (sent-back first), else the review. */
export function firstOpenStep(steps: readonly { key: StepKey; status: StepStatus }[]): StepKey {
  const attention = steps.find((s) => s.status === 'needs_attention');
  if (attention) return attention.key;
  const open = steps.find(
    (s) => s.key !== 'review' && (s.status === 'not_started' || s.status === 'in_progress'),
  );
  return open?.key ?? 'review';
}
