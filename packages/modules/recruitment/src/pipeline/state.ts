/*
 * The pure rules of the hiring pipeline (REC-06): the fixed machine kinds, which moves are allowed,
 * and the friendly status a candidate sees. No database here; the browser imports this file.
 */

/** The fixed machine kinds. Stages have custom names and order; later packages hook on kinds. */
export const stageKinds = [
  'new',
  'screening',
  'interview',
  'offer',
  'hired',
  'rejected',
  'withdrawn',
  'on_hold',
] as const;
export type StageKind = (typeof stageKinds)[number];

export const isStageKind = (value: string): value is StageKind =>
  (stageKinds as readonly string[]).includes(value);

/** Rejected and withdrawn applications are closed; they can be reopened into a live stage. */
export const closedKinds: readonly StageKind[] = ['rejected', 'withdrawn'];
/** Kinds a closed application may be reopened into. */
export const reopenKinds: readonly StageKind[] = ['new', 'screening', 'interview', 'on_hold'];

export type MoveRefusal =
  'sameStage' | 'hiredIsSetElsewhere' | 'fromHired' | 'reasonRequired' | 'reopenTarget';

export type MoveCheck = { ok: true } | { ok: false; code: MoveRefusal };

export interface MoveCheckInput {
  from: StageKind;
  to: StageKind;
  /** The two stages are the same row (a custom stage set may hold two stages of one kind). */
  sameStage: boolean;
  hasReason: boolean;
  /** Only the joining package may place an application in a `hired` stage. */
  allowHired?: boolean;
}

/** Whether an application may move from one stage to another. Refusals carry a code for the message. */
export function checkMove(input: MoveCheckInput): MoveCheck {
  const { from, to } = input;
  if (input.sameStage) return { ok: false, code: 'sameStage' };
  if (from === 'hired') return { ok: false, code: 'fromHired' };
  if (to === 'hired' && !input.allowHired) return { ok: false, code: 'hiredIsSetElsewhere' };
  if (closedKinds.includes(from) && !reopenKinds.includes(to)) {
    return { ok: false, code: 'reopenTarget' };
  }
  if (to === 'rejected' && !input.hasReason) return { ok: false, code: 'reasonRequired' };
  return { ok: true };
}

/** A move into this kind needs a reason from the reasons list. */
export const needsReason = (to: StageKind) => to === 'rejected';

/** The default friendly status per kind (translation keys under `pipeline.candidateStatus`); orgs override it as data. */
export const defaultCandidateStatus: Record<StageKind, string> = {
  new: 'received',
  screening: 'inReview',
  interview: 'interviewing',
  offer: 'offer',
  hired: 'selected',
  rejected: 'notSelected',
  withdrawn: 'withdrawn',
  on_hold: 'onHold',
};

export const candidateStatusKeys = [
  'received',
  'inReview',
  'interviewing',
  'offer',
  'selected',
  'notSelected',
  'withdrawn',
  'onHold',
] as const;
export type CandidateStatusKey = (typeof candidateStatusKeys)[number];

/** Stages of the default template. Data in the database after seeding; HR edits them there. */
export const defaultStageSet: { key: string; name: string; kind: StageKind; tint: number }[] = [
  { key: 'new', name: 'New', kind: 'new', tint: 1 },
  { key: 'screening', name: 'Screening', kind: 'screening', tint: 2 },
  { key: 'interview', name: 'Interview', kind: 'interview', tint: 3 },
  { key: 'offer', name: 'Offer', kind: 'offer', tint: 4 },
  { key: 'hired', name: 'Hired', kind: 'hired', tint: 5 },
  { key: 'on_hold', name: 'On hold', kind: 'on_hold', tint: 6 },
  { key: 'rejected', name: 'Rejected', kind: 'rejected', tint: 7 },
  { key: 'withdrawn', name: 'Withdrawn', kind: 'withdrawn', tint: 8 },
];

export interface StageDraft {
  key: string;
  name: string;
  kind: string;
}

/** Problems with a stage set a person is saving; empty means it can be stored. */
export function stageSetIssues(stages: readonly StageDraft[]): string[] {
  const issues: string[] = [];
  if (stages.length === 0 || stages.length > 20) issues.push('size');
  const keys = new Set<string>();
  for (const stage of stages) {
    if (!isStageKind(stage.kind)) issues.push('kind');
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(stage.key)) issues.push('key');
    if (keys.has(stage.key)) issues.push('duplicateKey');
    keys.add(stage.key);
    if (stage.name.trim().length < 1 || stage.name.length > 40) issues.push('name');
  }
  const kinds = stages.map((s) => s.kind);
  // Every set needs somewhere to start and a way to close an application.
  if (kinds[0] !== 'new') issues.push('firstMustBeNew');
  for (const required of ['rejected', 'withdrawn'] as const) {
    if (!kinds.includes(required)) issues.push(`missing_${required}`);
  }
  return [...new Set(issues)];
}
