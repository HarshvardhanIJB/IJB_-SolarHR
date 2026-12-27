import { and, asc, desc, eq, inArray } from '@solarhr/db/orm';
import { approvalRequests, ruleFieldProvenance, ruleVersions } from '@solarhr/db';
import {
  defineApprovalEntity,
  resubmitRequest,
  submitForApproval,
  ValidationError,
  withdrawRequest,
  type ApprovalOutcomeContext,
  type ScopedSession,
} from '@solarhr/core';
import {
  checkComponents,
  checkFormula,
  dayBefore,
  fieldValueSchema,
  regimeSelectorDefinition,
  regimeSelectorKey,
  ruleVersionSchema,
  stableStringify,
  versionShapeIssues,
  type FieldValue,
  type PackDefinition,
  type Regime,
  type RuleBook,
  type RuleVersion,
  type Scope,
} from '@solarhr/rules';
import { statesValue, type FieldProvenance } from '@solarhr/rules/packs';
import { ENTITY_TYPE } from './constants';
import { RuleInvalidError, RuleRefusedError, type FieldIssue } from './errors';
import { assertPackOpen } from './pack-gate';
import { rulesPermissions as p } from './permissions';
import { rulePacksResource, ruleVersionsResource } from './resources';
import { basePack, getVersionDetail, userNames, type VersionDetail } from './read';
import {
  draftConfidence,
  mergeSources,
  noteBesideRecord,
  type SourceInput,
  type StoredSource,
} from './sources';
import {
  assertEndDateMoveAllowed,
  bumpRevision,
  getVersionRow,
  isAuthor,
  getVersionRowByKey,
  requirePermission,
  rowToVersion,
  ruleRepository,
  type VersionRow,
} from './repository';

export { ENTITY_TYPE };

/*
 * Changing a rule value: a draft version (a copy of one that exists, with a new effective date or
 * as a correction), edits, submission. The approval engine decides; only an approval makes the
 * version `approved`, and the person who made the change cannot approve it.
 */

const EDITABLE = new Set(['none', 'sent_back', 'rejected']);
const groupOf = (v: Pick<RuleVersion, 'packKey' | 'scope' | 'regime'>) =>
  `${v.packKey}|${v.scope.country}/${v.scope.state ?? '*'}/${v.scope.entity ?? '*'}/${v.scope.grade ?? '*'}|${v.regime ?? '-'}`;

// ---------------------------------------------------------------- validation

/** Every pack definition of a book by key, regime selectors included. */
export function packsMap(book: RuleBook): Map<string, PackDefinition> {
  const map = new Map<string, PackDefinition>();
  for (const pack of book.packs()) {
    map.set(pack.key, pack);
    if (pack.regimeAware) map.set(regimeSelectorKey(pack.key), regimeSelectorDefinition(pack));
  }
  return map;
}

function pathText(path: readonly PropertyKey[]): string {
  return path.map(String).join('.');
}

/**
 * Every problem with a candidate version, attached to a field: schema (tables, numbers), shape,
 * formula and component diagnostics with line and column, and dates against the other approved
 * versions (overlap, pinned periods). An empty list means it can be saved and submitted.
 */
export async function validateVersion(
  s: ScopedSession,
  candidate: RuleVersion,
  options: {
    replacesVersionKey?: string | null;
    /** Validate against this book (for versions of packs not stored yet). */
    book?: RuleBook;
    /** Check only the data, not the dates against other versions. */
    dataOnly?: boolean;
  } = {},
): Promise<FieldIssue[]> {
  const issues: FieldIssue[] = [];
  const parsed = ruleVersionSchema.safeParse(candidate);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const [head, field, ...rest] = issue.path;
      if (head === 'values' && typeof field === 'string') {
        issues.push({
          field,
          code: 'schema',
          message: issue.message,
          path: pathText(rest),
        });
      } else {
        issues.push({
          field: '_version',
          code: 'schema',
          message: issue.message,
          path: pathText(issue.path),
        });
      }
    }
    return issues;
  }
  const version = parsed.data;
  const book = options.book ?? (await ruleRepository(s).loadRuleBook());
  let pack: PackDefinition;
  try {
    pack = book.pack(version.packKey.replace(/:regime$/, ''));
  } catch {
    return [{ field: '_version', code: 'unknownPack', message: 'Unknown rule pack.' }];
  }
  const selector = version.packKey.endsWith(':regime');
  const specPack = selector ? book.pack(version.packKey) : pack;
  for (const text of versionShapeIssues(specPack, version, packsMap(book))) {
    if (/\(line \d+, column \d+\)$/.test(text)) continue; // reported with positions below
    const match = /^Field "([a-z][a-z0-9_]*)"/.exec(text);
    if (match) issues.push({ field: match[1]!, code: 'shape', message: text });
    else if (/regime/i.test(text))
      issues.push({ field: '_version', code: 'regime', message: text });
    else issues.push({ field: '_version', code: 'shape', message: text });
  }

  for (const spec of specPack.fields) {
    const value = version.values[spec.name];
    if (!value) continue;
    if (spec.kind === 'formula' && value.kind === 'formula') {
      const env = book.formulaEnv(spec.variables);
      const r = checkFormula(value.source, env, { result: spec.result });
      if (!r.ok)
        for (const d of r.diagnostics)
          issues.push({
            field: spec.name,
            code: `formula.${d.code}`,
            message: d.message,
            line: d.line,
            column: d.column,
            params: { ...d.params },
          });
    }
    if (spec.kind === 'components' && value.kind === 'components') {
      const env = book.formulaEnv(spec.variables);
      const r = checkComponents(value.components, env);
      if (!r.ok)
        for (const d of r.diagnostics)
          issues.push({
            field: spec.name,
            code: `formula.${d.code}`,
            message: d.message,
            line: d.line,
            column: d.column,
            path: `components.${d.component ?? ''}.${d.part ?? 'formula'}`,
            params: { ...d.params },
          });
    }
  }

  if (options.dataOnly) return issues;

  // Dates against the approved versions of the same pack, scope and regime.
  const group = groupOf(version);
  const sameGroup = book
    .versions()
    .filter(
      (v) =>
        v.status === 'approved' &&
        v.id !== version.id &&
        groupOf(v) === group &&
        v.id !== options.replacesVersionKey,
    );
  const to = version.effectiveTo ?? '9999-12-31';
  for (const other of sameGroup) {
    const otherTo = other.effectiveTo ?? '9999-12-31';
    if (!(version.effectiveFrom <= otherTo && other.effectiveFrom <= to)) continue;
    if (other.effectiveFrom < version.effectiveFrom) {
      // The earlier version will be closed the day before this one starts, unless a payroll run
      // already used it for those days.
      try {
        const row = await getVersionRowByKey(s, other.id);
        if (row) await assertEndDateMoveAllowed(s, row, dayBefore(version.effectiveFrom));
      } catch (error) {
        if (!(error instanceof RuleRefusedError)) throw error;
        issues.push({
          field: '_version',
          code: 'pinnedPeriod',
          message: `A payroll run already used ${other.id} for days from ${version.effectiveFrom}.`,
          params: { ...error.params },
        });
      }
    } else {
      issues.push({
        field: '_version',
        code: 'overlap',
        message: `Overlaps the approved version ${other.id} (${other.effectiveFrom} to ${other.effectiveTo ?? 'open'}).`,
        params: { other: other.id, from: other.effectiveFrom, to: other.effectiveTo ?? '' },
      });
    }
  }
  return issues;
}

// ---------------------------------------------------------------- create

export interface CreateDraftInput {
  /** `new_effective`: the same values from a new date. `correction`: replaces the version. */
  mode: 'new_effective' | 'correction';
  /** Row id of the version to copy. */
  baseVersionId: string;
  effectiveFrom?: string | undefined;
  effectiveTo?: string | null | undefined;
  /** Defaults to the base version's scope (a new scope copies the values to it). */
  scope?: Scope | undefined;
  regime?: Regime | null | undefined;
  changeNote?: string | undefined;
}

function newKey(
  base: RuleVersion,
  scope: Scope,
  from: string,
  regime: Regime | undefined,
  n: number,
) {
  const where = [scope.country, scope.state, scope.entity, scope.grade].filter(Boolean).join('-');
  const id = [base.packKey.replace(':', '_'), where, regime, from].filter(Boolean).join('.');
  return n === 0 ? id : `${id}.d${n}`;
}

export async function createDraft(
  s: ScopedSession,
  input: CreateDraftInput,
): Promise<VersionDetail> {
  requirePermission(s, p['rules.version.manage']);
  const baseRow = await getVersionRow(s, input.baseVersionId);
  const base = rowToVersion(baseRow);
  if (input.mode === 'correction' && baseRow.status !== 'approved')
    throw new RuleRefusedError('errors.rules.correctionNeedsApproved');
  const scope = input.mode === 'correction' ? base.scope : (input.scope ?? base.scope);
  const regime =
    input.mode === 'correction'
      ? base.regime
      : input.regime === null
        ? undefined
        : (input.regime ?? base.regime);
  const from = input.mode === 'correction' ? base.effectiveFrom : input.effectiveFrom;
  if (!from) throw new ValidationError('errors.rules.needsDate');
  let to = input.mode === 'correction' ? base.effectiveTo : (input.effectiveTo ?? undefined);

  const repo = ruleRepository(s);
  const book = await repo.loadRuleBook();
  if (to === undefined && input.mode !== 'correction') {
    // Stop the new version the day before the next one in the same group starts.
    const later = book
      .versions()
      .filter(
        (v) =>
          v.status === 'approved' &&
          v.packKey === base.packKey &&
          groupOf(v) === groupOf({ packKey: base.packKey, scope, regime }) &&
          v.effectiveFrom > from,
      )
      .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : 1))[0];
    if (later) to = dayBefore(later.effectiveFrom);
  }

  let n = 0;
  while (await getVersionRowByKey(s, newKey(base, scope, from, regime, n))) n += 1;
  const version: RuleVersion = {
    id: newKey(base, scope, from, regime, n),
    packKey: base.packKey,
    effectiveFrom: from,
    ...(to ? { effectiveTo: to } : {}),
    scope,
    ...(regime ? { regime } : {}),
    status: 'draft',
    verified: false,
    source: base.source,
    changeNote: input.changeNote ?? '',
    values: structuredClone(base.values),
  };
  const { row } = await repo.saveVersionRow(version, {
    submission: 'none',
    origin: 'edit',
    basedOnId: baseRow.id,
    replacesBase: input.mode === 'correction',
  });
  await carryProvenance(s, baseRow, row);
  return getVersionDetail(s, row.id);
}

// A version's confirmation and sign-off belong to its place and its dates.
const placeOf = (v: RuleVersion) => stableStringify([v.scope, v.regime ?? null]);
const datesOf = (v: RuleVersion) => `${v.effectiveFrom}|${v.effectiveTo ?? ''}`;
/** Whether every day of `v` is a day `base` already covered. */
const within = (v: RuleVersion, base: RuleVersion) =>
  v.effectiveFrom >= base.effectiveFrom &&
  (base.effectiveTo === undefined ||
    (v.effectiveTo !== undefined && v.effectiveTo <= base.effectiveTo));

/**
 * A version moved to another place or other dates: nothing on it stays confirmed or signed off.
 * Each value keeps its author; who may not verify the version is decided at verification.
 */
async function resetForMove(s: ScopedSession, versionId: string): Promise<void> {
  const now = new Date();
  await s.tx
    .update(ruleFieldProvenance)
    .set({
      confidence: 'assumed',
      verification: 'unverified',
      verifiedBy: null,
      verifiedAt: null,
      verificationNote: null,
      firstVerifiedBy: null,
      firstVerifiedAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(ruleFieldProvenance.orgId, s.actor.orgId),
        eq(ruleFieldProvenance.versionId, versionId),
      ),
    );
}

/**
 * Copies source, confidence and sign-off of fields whose value is unchanged from the base version.
 * A copy for another place, or for days the base did not cover, takes the sources only.
 */
async function carryProvenance(s: ScopedSession, from: VersionRow, to: VersionRow): Promise<void> {
  const [first, copy] = [rowToVersion(from), rowToVersion(to)];
  const moved = placeOf(first) !== placeOf(copy) || !within(copy, first);
  const base = await s.tx
    .select()
    .from(ruleFieldProvenance)
    .where(
      and(eq(ruleFieldProvenance.orgId, s.actor.orgId), eq(ruleFieldProvenance.versionId, from.id)),
    );
  const baseByField = new Map(base.map((b) => [b.field, b]));
  const mine = await s.tx
    .select()
    .from(ruleFieldProvenance)
    .where(
      and(eq(ruleFieldProvenance.orgId, s.actor.orgId), eq(ruleFieldProvenance.versionId, to.id)),
    );
  for (const row of mine) {
    const b = baseByField.get(row.field);
    if (!b || b.valueHash !== row.valueHash) continue;
    await s.tx
      .update(ruleFieldProvenance)
      .set({
        sources: b.sources,
        review: b.review,
        note: b.note,
        // Unchanged values keep their original author: copying is not entering.
        enteredBy: b.enteredBy,
        enteredAt: b.enteredAt,
        // Moved: the rows keep what a new row has, assumed and unverified.
        ...(moved
          ? {}
          : {
              confidence: b.confidence,
              verification: b.verification,
              verifiedBy: b.verifiedBy,
              verifiedAt: b.verifiedAt,
              verificationNote: b.verificationNote,
            }),
      })
      .where(eq(ruleFieldProvenance.id, row.id));
  }
}

// ---------------------------------------------------------------- edit

export interface DraftPatch {
  values?: Record<string, FieldValue> | undefined;
  effectiveFrom?: string | undefined;
  effectiveTo?: string | null | undefined;
  scope?: Scope | undefined;
  regime?: Regime | null | undefined;
  changeNote?: string | undefined;
  /** Where each changed value comes from (the reviewer checks it). */
  provenance?:
    | Record<
        string,
        {
          sources?: SourceInput[] | undefined;
          confidence?: FieldProvenance['confidence'] | undefined;
          note?: string | null | undefined;
        }
      >
    | undefined;
}

export type SaveDraftResult =
  { ok: true; version: VersionDetail } | { ok: false; issues: FieldIssue[] };

function assertEditable(row: VersionRow): void {
  if (row.status !== 'draft' || !EDITABLE.has(row.submission))
    throw new RuleRefusedError('errors.rules.notEditable');
}

/** Candidate version from a row and a patch. Values are parsed one by one so a bad one is reported on its field. */
function applyPatch(
  row: VersionRow,
  patch: DraftPatch,
): { version: RuleVersion; issues: FieldIssue[] } {
  const base = rowToVersion(row);
  const issues: FieldIssue[] = [];
  const values: RuleVersion['values'] = { ...base.values };
  for (const [name, raw] of Object.entries(patch.values ?? {})) {
    const parsed = fieldValueSchema.safeParse(raw);
    if (!parsed.success) {
      for (const issue of parsed.error.issues)
        issues.push({
          field: name,
          code: 'schema',
          message: issue.message,
          path: pathText(issue.path),
        });
      continue;
    }
    values[name] = parsed.data;
  }
  const scope = patch.scope ?? base.scope;
  const regime = patch.regime === null ? undefined : (patch.regime ?? base.regime);
  const effectiveTo =
    patch.effectiveTo === null ? undefined : (patch.effectiveTo ?? base.effectiveTo);
  const version: RuleVersion = {
    ...base,
    effectiveFrom: patch.effectiveFrom ?? base.effectiveFrom,
    scope,
    values,
    changeNote: patch.changeNote ?? base.changeNote,
  };
  delete (version as { effectiveTo?: string }).effectiveTo;
  delete (version as { regime?: Regime }).regime;
  if (effectiveTo) version.effectiveTo = effectiveTo;
  if (regime) version.regime = regime;
  return { version, issues };
}

/**
 * Saves a draft. Nothing is stored while there are problems: they come back per field so the
 * screen can show each one where it belongs. A changed value starts unverified, entered by you.
 */
export async function saveDraft(
  s: ScopedSession,
  id: string,
  patch: DraftPatch,
): Promise<SaveDraftResult> {
  requirePermission(s, p['rules.version.manage']);
  const row = await getVersionRow(s, id);
  assertEditable(row);
  const { version, issues } = applyPatch(row, patch);
  if (issues.length > 0) return { ok: false, issues };
  const replaces = await replacedKey(s, row);
  const found = await validateVersion(s, version, { replacesVersionKey: replaces });
  if (found.length > 0) return { ok: false, issues: found };
  const repo = ruleRepository(s);
  const { row: saved } = await repo.saveVersionRow(version);
  const before = rowToVersion(row);
  if (placeOf(before) !== placeOf(version) || datesOf(before) !== datesOf(version))
    await resetForMove(s, saved.id);
  if (patch.provenance) await applyProvenance(s, saved, patch.provenance);
  return { ok: true, version: await getVersionDetail(s, saved.id) };
}

async function replacedKey(s: ScopedSession, row: VersionRow): Promise<string | null> {
  if (!row.replacesBase || !row.basedOnId) return null;
  const [base] = await s.list(ruleVersionsResource, {
    where: eq(ruleVersions.id, row.basedOnId),
    limit: 1,
  });
  return base?.versionKey ?? null;
}

async function applyProvenance(
  s: ScopedSession,
  row: VersionRow,
  provenance: NonNullable<DraftPatch['provenance']>,
): Promise<void> {
  const rowsOf = (versionId: string) =>
    s.tx
      .select()
      .from(ruleFieldProvenance)
      .where(
        and(
          eq(ruleFieldProvenance.orgId, s.actor.orgId),
          eq(ruleFieldProvenance.versionId, versionId),
        ),
      );
  const stored = new Map((await rowsOf(row.id)).map((r) => [r.field, r]));
  const base = new Map(
    (row.basedOnId ? await rowsOf(row.basedOnId) : []).map((r) => [r.field, r.valueHash]),
  );
  const values = row.values as Record<string, FieldValue>;
  for (const [field, update] of Object.entries(provenance)) {
    const current = stored.get(field);
    const value = values[field];
    if (!current || !value) continue;
    const unchanged = current.valueHash === base.get(field);
    const set: Partial<typeof ruleFieldProvenance.$inferInsert> = { updatedAt: new Date() };
    if (update.sources)
      set.sources = mergeSources(
        current.sources as StoredSource[],
        update.sources,
        (cited) => unchanged || statesValue(cited.states, value),
      );
    if (update.confidence)
      set.confidence = draftConfidence(
        update.confidence,
        current.confidence as FieldProvenance['confidence'],
        unchanged,
      );
    // The record of what was cited before a value changed stays beside a new note.
    if (update.note !== undefined) set.note = noteBesideRecord(update.note, current.note);
    await s.tx
      .update(ruleFieldProvenance)
      .set(set)
      .where(
        and(
          eq(ruleFieldProvenance.orgId, s.actor.orgId),
          eq(ruleFieldProvenance.versionId, row.id),
          eq(ruleFieldProvenance.field, field),
        ),
      );
  }
}

/** Problems with the draft as it is stored (used by the screens before submitting). */
export async function validateDraft(s: ScopedSession, id: string): Promise<FieldIssue[]> {
  requirePermission(s, p['rules.pack.read']);
  const row = await getVersionRow(s, id);
  return validateVersion(s, rowToVersion(row), { replacesVersionKey: await replacedKey(s, row) });
}

/** Abandons a draft: it is retired, never deleted. */
export async function discardDraft(s: ScopedSession, id: string): Promise<void> {
  requirePermission(s, p['rules.version.manage']);
  const row = await getVersionRow(s, id);
  if (row.status !== 'draft' || row.submission === 'pending')
    throw new RuleRefusedError('errors.rules.notEditable');
  const repo = ruleRepository(s);
  await repo.saveVersionRow({ ...rowToVersion(row), status: 'retired' }, { submission: 'none' });
  await s.audit({
    action: 'rules.version.discard',
    entityType: 'rules.version',
    entityId: row.id,
    metadata: { versionKey: row.versionKey },
  });
}

// ---------------------------------------------------------------- what will change

export interface FieldChange {
  field: string;
  kind: FieldValue['kind'];
  before: FieldValue | null;
  after: FieldValue | null;
}

export function diffValues(
  before: Readonly<Record<string, FieldValue>> | null,
  after: Readonly<Record<string, FieldValue>>,
  order?: readonly string[],
): FieldChange[] {
  const names = [
    ...new Set([...(order ?? []), ...Object.keys(before ?? {}), ...Object.keys(after)]),
  ];
  const out: FieldChange[] = [];
  for (const field of names) {
    const a = before?.[field] ?? null;
    const b = after[field] ?? null;
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    out.push({ field, kind: (b ?? a)!.kind, before: a, after: b });
  }
  return out;
}

export interface DraftSummary {
  version: VersionDetail;
  /** The version it is copied from or corrects, if any. */
  base: VersionDetail | null;
  /** Versions that approving it will end the day before it starts. */
  closes: {
    id: string;
    versionKey: string;
    effectiveFrom: string;
    effectiveTo: string | null;
    newEnd: string;
  }[];
  /** The version it replaces (a correction). */
  retires: { id: string; versionKey: string } | null;
  changes: FieldChange[];
  dateChange: { from: string; to: string | null; baseFrom: string; baseTo: string | null } | null;
  issues: FieldIssue[];
}

/** What approving a draft will change, for the maker before submitting and the approver deciding. */
export async function summariseDraft(s: ScopedSession, id: string): Promise<DraftSummary> {
  requirePermission(s, p['rules.pack.read']);
  const row = await getVersionRow(s, id);
  const version = await getVersionDetail(s, id);
  const base = row.basedOnId ? await getVersionDetail(s, row.basedOnId).catch(() => null) : null;
  const pack = await basePack(s, row.packKey);
  const order = row.packKey.endsWith(':regime') ? ['regime'] : pack.fields.map((f) => f.name);
  const baseValues = base ? Object.fromEntries(base.fields.map((f) => [f.field, f.value])) : null;
  const book = await ruleRepository(s).loadRuleBook();
  const me = rowToVersion(row);
  const closes = book
    .versions()
    .filter(
      (v) =>
        v.status === 'approved' &&
        v.id !== me.id &&
        groupOf(v) === groupOf(me) &&
        v.effectiveFrom < me.effectiveFrom &&
        (v.effectiveTo ?? '9999-12-31') >= me.effectiveFrom &&
        !(row.replacesBase && base && v.id === base.versionKey),
    )
    .map((v) => ({
      id: v.id,
      versionKey: v.id,
      effectiveFrom: v.effectiveFrom,
      effectiveTo: v.effectiveTo ?? null,
      newEnd: dayBefore(me.effectiveFrom),
    }));
  const issues = row.status === 'draft' ? await validateDraft(s, id) : [];
  return {
    version,
    base,
    closes,
    retires: row.replacesBase && base ? { id: base.id, versionKey: base.versionKey } : null,
    changes: diffValues(
      baseValues,
      Object.fromEntries(version.fields.map((f) => [f.field, f.value])),
      order,
    ),
    dateChange:
      base &&
      (base.effectiveFrom !== version.effectiveFrom || base.effectiveTo !== version.effectiveTo)
        ? {
            from: version.effectiveFrom,
            to: version.effectiveTo,
            baseFrom: base.effectiveFrom,
            baseTo: base.effectiveTo,
          }
        : null,
    issues,
  };
}

// ---------------------------------------------------------------- submit, withdraw

function titleFor(pack: PackDefinition, row: VersionRow): string {
  const where = row.scopeState ? ` (${row.scopeState})` : '';
  return `Rule change: ${pack.label}${where} from ${row.effectiveFrom}`.slice(0, 200);
}

/** Submits a valid, changed draft to the approval engine (or resubmits one that was sent back). */
export async function submitDraft(s: ScopedSession, id: string): Promise<VersionDetail> {
  requirePermission(s, p['rules.version.manage']);
  const row = await getVersionRow(s, id);
  assertEditable(row);
  await assertPackOpen(s, row.packKey);
  const issues = await validateVersion(s, rowToVersion(row), {
    replacesVersionKey: await replacedKey(s, row),
  });
  if (issues.length > 0) throw new RuleInvalidError(issues);
  const summary = await summariseDraft(s, id);
  if (summary.base && summary.changes.length === 0 && !summary.dateChange)
    throw new RuleRefusedError('errors.rules.noChange');
  const pack = await basePack(s, row.packKey);
  const [open] = await s.tx
    .select()
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, ENTITY_TYPE),
        eq(approvalRequests.entityId, row.id),
        inArray(approvalRequests.status, ['sent_back']),
      ),
    );
  const facts = {
    packKey: row.packKey,
    effectiveFrom: row.effectiveFrom,
    ...(row.scopeState ? { state: row.scopeState } : {}),
    changedFields: summary.changes.length,
  };
  const makerId = row.createdBy ?? s.actor.userId!;
  let title = titleFor(pack, row);
  const send = async (heading: string) => {
    if (open) await resubmitRequest(s, open.id, { facts, title: heading });
    else
      await submitForApproval(s, {
        entityType: ENTITY_TYPE,
        entityId: row.id,
        makerId,
        title: heading,
        facts,
      });
  };
  try {
    await send(title);
  } catch (error) {
    // A pack label that looks like a personal figure is refused by the approval guard: use a plain title.
    if (!(error instanceof ValidationError) || !/title|sensitive/i.test(error.code)) throw error;
    title = `Rule change: ${row.packKey} from ${row.effectiveFrom}`;
    await send(title);
  }
  await setSubmission(s, row, 'pending', 'rules.version.submit');
  return getVersionDetail(s, row.id);
}

export async function withdrawDraft(s: ScopedSession, id: string): Promise<VersionDetail> {
  requirePermission(s, p['rules.version.manage']);
  const row = await getVersionRow(s, id);
  const [open] = await s.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, ENTITY_TYPE),
        eq(approvalRequests.entityId, row.id),
        inArray(approvalRequests.status, ['pending', 'sent_back']),
      ),
    )
    .orderBy(desc(approvalRequests.submittedAt));
  if (!open) throw new RuleRefusedError('errors.rules.notSubmitted');
  await withdrawRequest(s, open.id);
  return getVersionDetail(s, row.id);
}

async function setSubmission(
  s: ScopedSession,
  row: VersionRow,
  submission: VersionRow['submission'],
  action: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  await s.tx
    .update(ruleVersions)
    .set({ submission, updatedAt: new Date() })
    .where(and(eq(ruleVersions.orgId, s.actor.orgId), eq(ruleVersions.id, row.id)));
  await s.audit({
    action,
    entityType: 'rules.version',
    entityId: row.id,
    before: { submission: row.submission },
    after: { submission },
    metadata: { versionKey: row.versionKey, ...metadata },
  });
}

// ---------------------------------------------------------------- approval outcome

/**
 * A module may refuse the approval of a version of its own packs (for instance an incentive scheme that
 * would pay the approver). It runs inside the approver's decision, after the maker check; a throw rolls
 * the decision back. Registered once at import.
 */
export type VersionApprovalCheck = (
  trusted: ScopedSession,
  input: { version: RuleVersion; approverId: string },
) => Promise<void>;

const approvalChecks: VersionApprovalCheck[] = [];

export function registerVersionApprovalCheck(check: VersionApprovalCheck): void {
  approvalChecks.push(check);
}

/**
 * Makes an approved draft live: ends the versions it follows, retires the one it corrects,
 * then approves it. Runs in the approver's decision transaction (a refusal rolls the decision
 * back). `approverId` is the person who decided; the system session writes the rows.
 */
export async function activateVersion(
  trusted: ScopedSession,
  input: { versionId: string; approverId: string; requestId: string },
): Promise<void> {
  const row = await getVersionRow(trusted, input.versionId);
  if (row.status !== 'draft') throw new RuleRefusedError('errors.rules.notEditable');
  // Nobody who ever saved the draft decides it, however long ago and whoever saved after them.
  if (input.approverId === row.updatedBy || (await isAuthor(trusted, row, input.approverId)))
    throw new RuleRefusedError('errors.rules.approverIsMaker');
  const version = rowToVersion(row);
  for (const check of approvalChecks)
    await check(trusted, { version, approverId: input.approverId });
  const replaces = await replacedKey(trusted, row);
  const issues = await validateVersion(trusted, version, { replacesVersionKey: replaces });
  if (issues.length > 0) throw new RuleInvalidError(issues);

  const repo = ruleRepository(trusted);
  const book = await repo.loadRuleBook();
  const closed: string[] = [];
  if (replaces) {
    const baseRow = await getVersionRowByKey(trusted, replaces);
    if (baseRow && baseRow.status === 'approved') {
      await repo.saveVersionRow(
        { ...rowToVersion(baseRow), status: 'retired' },
        {},
        { validated: true, skipRevision: true },
      );
      closed.push(`${replaces}:retired`);
    }
  }
  for (const other of book.versions()) {
    if (
      other.status !== 'approved' ||
      other.id === version.id ||
      other.id === replaces ||
      groupOf(other) !== groupOf(version) ||
      other.effectiveFrom >= version.effectiveFrom ||
      (other.effectiveTo ?? '9999-12-31') < version.effectiveFrom
    )
      continue;
    const otherRow = await getVersionRowByKey(trusted, other.id);
    if (!otherRow) continue;
    await repo.saveVersionRow(
      { ...rowToVersion(otherRow), effectiveTo: dayBefore(version.effectiveFrom) },
      {},
      { validated: true, skipRevision: true },
    );
    closed.push(`${other.id}:ends ${dayBefore(version.effectiveFrom)}`);
  }

  const fields = await trusted.tx
    .select({ verification: ruleFieldProvenance.verification })
    .from(ruleFieldProvenance)
    .where(
      and(
        eq(ruleFieldProvenance.orgId, trusted.actor.orgId),
        eq(ruleFieldProvenance.versionId, row.id),
      ),
    );
  const verified = fields.length > 0 && fields.every((f) => f.verification === 'verified');
  await repo.saveVersionRow(
    { ...version, status: 'approved', verified },
    {
      submission: 'none',
      approvedBy: input.approverId,
      approvedAt: new Date(),
      approvalRequestId: input.requestId,
    },
    { validated: true, skipRevision: true },
  );
  // One move of the counter for the whole approval; the next read rebuilds the book once.
  await bumpRevision(trusted);
  await trusted.audit({
    action: 'rules.version.approve',
    entityType: 'rules.version',
    entityId: row.id,
    before: { status: 'draft' },
    after: { status: 'approved', verified },
    metadata: {
      versionKey: row.versionKey,
      packKey: row.packKey,
      approverId: input.approverId,
      requestId: input.requestId,
      closed,
    },
  });
}

async function onOutcome(
  { trusted, request }: ApprovalOutcomeContext,
  submission: VersionRow['submission'],
  action: string,
  comment: string | null,
): Promise<void> {
  const row = await getVersionRow(trusted, request.entityId);
  await setSubmission(trusted, row, submission, action, {
    requestId: request.id,
    ...(comment ? { comment } : {}),
  });
}

/** Registers the approval entity (importing the module does it). */
export function registerRuleApproval(): void {
  defineApprovalEntity({
    entityType: ENTITY_TYPE,
    subject: 'none',
    noSubjectReason: 'A rule pack version is organisation policy, not about one person.',
    readPermission: p['rules.pack.read'],
    onApproved: async ({ session, trusted, request }) => {
      await activateVersion(trusted, {
        versionId: request.entityId,
        approverId: session.actor.userId!,
        requestId: request.id,
      });
    },
    onRejected: (ctx) => onOutcome(ctx, 'rejected', 'rules.version.reject', ctx.comment),
    onSentBack: (ctx) => onOutcome(ctx, 'sent_back', 'rules.version.send_back', ctx.comment),
    onWithdrawn: (ctx) => onOutcome(ctx, 'none', 'rules.version.withdraw', ctx.comment),
  });
}

registerRuleApproval();

/** Drafts waiting to be worked on or decided, for the changes screen. */
export async function listDrafts(s: ScopedSession): Promise<
  {
    id: string;
    packKey: string;
    packLabel: string;
    versionKey: string;
    effectiveFrom: string;
    scope: Scope;
    submission: VersionRow['submission'];
    createdByName: string | null;
    updatedAt: string;
    requestId: string | null;
  }[]
> {
  requirePermission(s, p['rules.pack.read']);
  const rows = await s.list(ruleVersionsResource, {
    where: eq(ruleVersions.status, 'draft'),
    orderBy: [desc(ruleVersions.updatedAt)],
  });
  const requests = rows.length
    ? await s.tx
        .select({
          id: approvalRequests.id,
          entityId: approvalRequests.entityId,
          status: approvalRequests.status,
        })
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.orgId, s.actor.orgId),
            eq(approvalRequests.entityType, ENTITY_TYPE),
            inArray(
              approvalRequests.entityId,
              rows.map((r) => r.id),
            ),
          ),
        )
        .orderBy(asc(approvalRequests.submittedAt))
    : [];
  const latest = new Map(requests.map((r) => [r.entityId, r.id]));
  const labels = new Map((await s.list(rulePacksResource)).map((r) => [r.key, r.label]));
  const names = await userNames(
    s,
    rows.map((r) => r.createdBy),
  );
  return rows.map((r) => ({
    id: r.id,
    packKey: r.packKey,
    packLabel: labels.get(r.packKey.replace(/:regime$/, '')) ?? r.packKey,
    versionKey: r.versionKey,
    effectiveFrom: r.effectiveFrom,
    scope: rowToVersion(r).scope,
    submission: r.submission,
    createdByName: r.createdBy ? (names.get(r.createdBy) ?? null) : null,
    updatedAt: r.updatedAt.toISOString(),
    requestId: latest.get(r.id) ?? null,
  }));
}
