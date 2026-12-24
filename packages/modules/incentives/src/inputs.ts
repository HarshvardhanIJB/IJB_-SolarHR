import { and, desc, eq, gte, inArray, lte, sql } from '@solarhr/db/orm';
import {
  departments,
  incentiveCycleInputs,
  incentiveCycles,
  incentiveInputs,
  incentiveSchemes,
  people,
} from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { AUDIT } from './constants';
import { orgToday, ownPerson, personLines, requirePermission, visiblePeople } from './context';
import { incentivePermissions as p } from './permissions';
import { formatMilli, isDate, parseMilli, type Kind, type SchemeTerms } from './pure';
import { schemeRow, termsOn, type SchemeRow } from './schemes';

/*
 * Inputs: what happened (a sale closed, megawatts commissioned, a milestone recorded). An input
 * belongs to the cycle its date falls in. Nobody enters an input that pays themselves, a fact
 * entered twice is refused, and an input is never edited: a wrong one is voided and entered again.
 */

export interface Share {
  personId: string;
  bps?: number | undefined;
  role?: string | undefined;
}

export interface RawInput {
  schemeId: string;
  measure: 'value' | 'target';
  personId?: string | undefined;
  departmentId?: string | undefined;
  ref: string;
  periodFrom: string;
  periodTo: string;
  occurredOn?: string | undefined;
  value: string;
  shares: Share[];
  evidence: string;
}

export interface PreparedInput {
  scheme: SchemeRow;
  kind: Kind;
  measureKey: string;
  personId: string | null;
  departmentId: string | null;
  ref: string;
  periodFrom: string;
  periodTo: string;
  occurredOn: string;
  valueMilli: bigint;
  shares: { personId: string; bps?: number; role?: string }[];
  evidence: string;
  dedupeKey: string;
  isEvent: boolean;
  subjectKey: string;
}

const fail = (code: string): never => {
  throw new ValidationError(`errors.incentives.${code}`);
};

/** The login's own person, or null when the login has none. */
async function ownPersonId(s: ScopedSession): Promise<string | null> {
  try {
    return (await ownPerson(s)).personId;
  } catch {
    return null;
  }
}

/** Whether the signed-in user sits in the department on the date: a figure about it pays them. */
async function inOwnDepartment(
  s: ScopedSession,
  departmentId: string,
  date: string,
): Promise<boolean> {
  if (!s.actor.userId) return false;
  const result = await s.tx.execute<{ yes: boolean }>(
    sql`select incentive_user_in_department(${s.actor.userId}::uuid, ${departmentId}::uuid, ${date}::date) as yes`,
  );
  return result.rows[0]?.yes === true;
}

/** Checks one input and works out what would be stored; writes nothing. Throws `errors.incentives.*`. */
export async function prepareInput(s: ScopedSession, raw: RawInput): Promise<PreparedInput> {
  requirePermission(s, p['incentives.input.enter']);
  const scheme = await schemeRow(s, raw.schemeId);
  const kind = scheme.kind as Kind;
  if (kind === 'retention') fail('noInputsForKind');
  if (!isDate(raw.periodFrom) || !isDate(raw.periodTo) || raw.periodFrom > raw.periodTo)
    fail('badPeriod');
  const occurredOn = raw.occurredOn ?? raw.periodTo;
  if (!isDate(occurredOn) || occurredOn < raw.periodFrom || occurredOn > raw.periodTo)
    fail('badOccurredOn');
  const found = (await termsOn(s, scheme, occurredOn)) ?? (await termsOn(s, scheme, raw.periodTo));
  if (!found) return fail('noVersion');
  const terms: SchemeTerms = found.terms;
  const valueMilli = parseMilli(raw.value);
  if (valueMilli === null) return fail('badValue');
  const evidence = raw.evidence.trim();
  if (evidence.length < 3) fail('evidenceNeeded');
  const ref = raw.ref.trim().slice(0, 120);
  if (raw.measure === 'target' && kind !== 'target') fail('targetOnlyForTarget');
  const personId: string | null = raw.personId ?? null;
  const departmentId: string | null = raw.departmentId ?? null;
  const shares: { personId: string; bps?: number; role?: string }[] = [];

  if (kind === 'target' || kind === 'slab') {
    if ((personId === null) === (departmentId === null)) fail('personOrTeam');
    if (raw.shares.length > 0) fail('noShares');
  } else if (kind === 'referral') {
    if (personId === null || departmentId !== null) fail('referrerNeeded');
    if (ref === '') fail('refNeeded');
    if (raw.shares.length > 0) fail('noShares');
  } else {
    // deal, milestone: the people are the shares
    if (personId !== null || departmentId !== null) fail('sharesOnly');
    if (ref === '') fail('refNeeded');
    if (raw.shares.length === 0) fail('sharesNeeded');
    const seen = new Set<string>();
    for (const sh of raw.shares) {
      if (seen.has(sh.personId + (sh.role ?? ''))) fail('shareTwice');
      seen.add(sh.personId + (sh.role ?? ''));
      if (kind === 'deal') {
        const bps = sh.bps;
        if (bps === undefined || !Number.isInteger(bps) || bps < 1 || bps > 10_000)
          throw new ValidationError('errors.incentives.badShares');
        shares.push({ personId: sh.personId, bps });
      } else {
        const roles = terms.milestone?.roleShares.map((r) => r.role) ?? [];
        const role = sh.role;
        if (!role || !roles.includes(role)) throw new ValidationError('errors.incentives.badRole');
        shares.push({ personId: sh.personId, role });
      }
    }
    if (kind === 'deal' && shares.reduce((n, x) => n + (x.bps ?? 0), 0) !== 10_000)
      fail('sharesTotal');
    if (kind === 'deal' && terms.deal?.basis === 'share_of_value' && valueMilli % 10n !== 0n)
      fail('valueDecimals');
  }

  const beneficiaries = [
    ...new Set([...(personId ? [personId] : []), ...shares.map((x) => x.personId)]),
  ];
  if (beneficiaries.length > 0) {
    const visible = await visiblePeople(s, beneficiaries, p['incentives.input.enter']);
    if (beneficiaries.some((id) => !visible.has(id))) throw new NotFoundError();
    const own = await ownPersonId(s);
    if (own !== null && beneficiaries.includes(own))
      throw new ValidationError('errors.incentives.ownInput');
  }
  if (departmentId !== null && (await inOwnDepartment(s, departmentId, occurredOn)))
    throw new ValidationError('errors.incentives.ownTeam');
  if (departmentId !== null) {
    const [d] = await s.tx
      .select({ id: departments.id })
      .from(departments)
      .where(and(eq(departments.orgId, s.actor.orgId), eq(departments.id, departmentId)));
    if (!d) throw new NotFoundError();
  }
  const subject = personId ?? departmentId ?? '';
  const isEvent = kind === 'deal' || kind === 'milestone' || kind === 'referral';
  // A deal, milestone or referral is paid once, whatever period it is entered for or by whom: its key
  // is the measure and the reference alone. A plain measure is one figure of a subject for a period.
  const dedupeKey = isEvent
    ? [raw.measure, ref.toLowerCase()].join('|')
    : [raw.measure, subject, ref.toLowerCase(), raw.periodFrom, raw.periodTo].join('|');
  return {
    scheme,
    kind,
    measureKey: raw.measure === 'target' ? `${terms.measureKey}_target` : terms.measureKey,
    personId,
    departmentId,
    ref,
    periodFrom: raw.periodFrom,
    periodTo: raw.periodTo,
    occurredOn,
    valueMilli,
    shares,
    evidence,
    dedupeKey,
    isEvent,
    subjectKey: subject,
  };
}

/** A cycle of the scheme that already holds the input's date and has gone past computing. */
async function lockedCycle(s: ScopedSession, schemeId: string, date: string): Promise<boolean> {
  const rows = await s.tx
    .select({ id: incentiveCycles.id })
    .from(incentiveCycles)
    .where(
      and(
        eq(incentiveCycles.orgId, s.actor.orgId),
        eq(incentiveCycles.schemeId, schemeId),
        lte(incentiveCycles.periodFrom, date),
        gte(incentiveCycles.periodTo, date),
        inArray(incentiveCycles.status, ['verified', 'approved']),
      ),
    );
  return rows.length > 0;
}

/** The same fact already entered, or (a plain figure) one of the same subject and reference over an overlapping period. */
export async function inputClash(s: ScopedSession, prepared: PreparedInput): Promise<boolean> {
  const [dupe] = await s.tx
    .select({ id: incentiveInputs.id })
    .from(incentiveInputs)
    .where(
      and(
        eq(incentiveInputs.orgId, s.actor.orgId),
        eq(incentiveInputs.schemeId, prepared.scheme.id),
        eq(incentiveInputs.dedupeKey, prepared.dedupeKey),
        sql`${incentiveInputs.voidedAt} is null`,
      ),
    );
  if (dupe) return true;
  if (prepared.isEvent) return false;
  // One figure of a subject and reference at a time: periods never overlap (the database says so too).
  const [overlap] = await s.tx
    .select({ id: incentiveInputs.id })
    .from(incentiveInputs)
    .where(
      and(
        eq(incentiveInputs.orgId, s.actor.orgId),
        eq(incentiveInputs.schemeId, prepared.scheme.id),
        eq(incentiveInputs.measureKey, prepared.measureKey),
        eq(incentiveInputs.subjectKey, prepared.subjectKey),
        eq(incentiveInputs.isEvent, false),
        sql`lower(${incentiveInputs.ref}) = ${prepared.ref.toLowerCase()}`,
        sql`${incentiveInputs.voidedAt} is null`,
        lte(incentiveInputs.periodFrom, prepared.periodTo),
        gte(incentiveInputs.periodTo, prepared.periodFrom),
      ),
    );
  return overlap !== undefined;
}

async function store(
  s: ScopedSession,
  prepared: PreparedInput,
  source: 'entry' | 'upload',
): Promise<string> {
  if (await inputClash(s, prepared)) throw new ConflictError('errors.incentives.duplicateInput');
  if (await lockedCycle(s, prepared.scheme.id, prepared.occurredOn))
    throw new ConflictError('errors.incentives.cycleLocked');
  const today = await orgToday(s.tx, s.actor.orgId);
  const [row] = await s.tx
    .insert(incentiveInputs)
    .values({
      orgId: s.actor.orgId,
      schemeId: prepared.scheme.id,
      measureKey: prepared.measureKey,
      personId: prepared.personId,
      departmentId: prepared.departmentId,
      ref: prepared.ref,
      periodFrom: prepared.periodFrom,
      periodTo: prepared.periodTo,
      occurredOn: prepared.occurredOn,
      valueMilli: prepared.valueMilli,
      shares: prepared.shares,
      evidence: prepared.evidence,
      source,
      dedupeKey: prepared.dedupeKey,
      isEvent: prepared.isEvent,
      subjectKey: prepared.subjectKey,
      enteredBy: s.actor.userId!,
      enteredOn: today,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: incentiveInputs.id });
  await s.audit({
    action: 'incentives.input.enter',
    entityType: AUDIT.input,
    entityId: row!.id,
    after: { schemeId: prepared.scheme.id, source, occurredOn: prepared.occurredOn },
  });
  return row!.id;
}

/** Enters one input. Needs `incentives.input.enter`. */
export async function enterInput(s: ScopedSession, raw: RawInput): Promise<{ id: string }> {
  const prepared = await prepareInput(s, raw);
  return { id: await store(s, prepared, 'entry') };
}

/** Enters many (an upload): all or none, in the caller's transaction. */
export async function enterInputs(
  s: ScopedSession,
  rows: RawInput[],
  source: 'entry' | 'upload',
): Promise<number> {
  for (const raw of rows) await store(s, await prepareInput(s, raw), source);
  return rows.length;
}

/** Voids a wrong input (a reason of three letters or more). It is then entered again, not edited. */
export async function voidInput(
  s: ScopedSession,
  inputId: string,
  reason: string,
): Promise<{ id: string }> {
  requirePermission(s, p['incentives.input.enter']);
  if (reason.trim().length < 3) throw new ValidationError('errors.incentives.reasonNeeded');
  const [row] = await s.tx
    .select()
    .from(incentiveInputs)
    .where(and(eq(incentiveInputs.orgId, s.actor.orgId), eq(incentiveInputs.id, inputId)))
    .for('update');
  if (!row) throw new NotFoundError();
  if (row.voidedAt) throw new ConflictError('errors.incentives.alreadyVoided');
  const beneficiaries = [
    ...(row.personId ? [row.personId] : []),
    ...row.shares.map((x) => x.personId),
  ];
  if (beneficiaries.length > 0) {
    const visible = await visiblePeople(s, beneficiaries, p['incentives.input.enter']);
    if (beneficiaries.some((id) => !visible.has(id))) throw new NotFoundError();
    const own = await ownPersonId(s);
    if (own !== null && beneficiaries.includes(own))
      throw new ValidationError('errors.incentives.ownInput');
  }
  if (row.departmentId !== null && (await inOwnDepartment(s, row.departmentId, row.occurredOn)))
    throw new ValidationError('errors.incentives.ownTeam');
  const used = await s.tx
    .select({ status: incentiveCycles.status })
    .from(incentiveCycleInputs)
    .innerJoin(incentiveCycles, eq(incentiveCycles.id, incentiveCycleInputs.cycleId))
    .where(eq(incentiveCycleInputs.inputId, inputId));
  // An input a paid (or closed) cycle used is never voided and entered again: the key would be free and the same sale paid twice.
  if (used.some((u) => u.status === 'paid' || u.status === 'closed'))
    throw new ConflictError('errors.incentives.inputPaid');
  if (used.some((u) => u.status === 'verified' || u.status === 'approved'))
    throw new ConflictError('errors.incentives.cycleLocked');
  await s.tx
    .update(incentiveInputs)
    .set({ voidedAt: new Date(), voidedBy: s.actor.userId, voidReason: reason.trim() })
    .where(eq(incentiveInputs.id, inputId));
  await s.audit({
    action: 'incentives.input.void',
    entityType: AUDIT.input,
    entityId: inputId,
    after: { reason: reason.trim() },
  });
  return { id: inputId };
}

export interface InputRow {
  id: string;
  schemeId: string;
  schemeName: string;
  measure: 'value' | 'target';
  measureKey: string;
  personId: string | null;
  personName: string | null;
  team: string | null;
  ref: string;
  periodFrom: string;
  periodTo: string;
  occurredOn: string;
  value: string;
  shares: { personId: string; name: string; bps: number | null; role: string | null }[];
  evidence: string;
  source: string;
  enteredOn: string;
  status: 'open' | 'in_cycle' | 'paid' | 'voided';
  voidReason: string | null;
}

/** The inputs the caller may see. Needs `incentives.input.read`. */
export async function listInputs(
  s: ScopedSession,
  filter: {
    schemeId?: string | undefined;
    from?: string | undefined;
    to?: string | undefined;
    limit?: number | undefined;
  } = {},
): Promise<InputRow[]> {
  requirePermission(s, p['incentives.input.read']);
  const rows = await s.tx
    .select({ input: incentiveInputs, schemeName: incentiveSchemes.name })
    .from(incentiveInputs)
    .innerJoin(incentiveSchemes, eq(incentiveSchemes.id, incentiveInputs.schemeId))
    .where(
      and(
        eq(incentiveInputs.orgId, s.actor.orgId),
        filter.schemeId ? eq(incentiveInputs.schemeId, filter.schemeId) : undefined,
        filter.from ? gte(incentiveInputs.occurredOn, filter.from) : undefined,
        filter.to ? lte(incentiveInputs.occurredOn, filter.to) : undefined,
      ),
    )
    .orderBy(desc(incentiveInputs.occurredOn), desc(incentiveInputs.createdAt))
    .limit(Math.min(filter.limit ?? 200, 500));
  if (rows.length === 0) return [];
  const ids = [
    ...new Set(
      rows.flatMap(({ input }) => [
        ...(input.personId ? [input.personId] : []),
        ...input.shares.map((x) => x.personId),
      ]),
    ),
  ];
  const visible = await visiblePeople(s, ids, p['incentives.input.read']);
  const names = await personLines(s, ids);
  const teamIds = [
    ...new Set(rows.flatMap(({ input }) => (input.departmentId ? [input.departmentId] : []))),
  ];
  const teams = teamIds.length
    ? await s.tx
        .select({ id: departments.id, name: departments.name })
        .from(departments)
        .where(inArray(departments.id, teamIds))
    : [];
  const teamName = new Map(teams.map((t) => [t.id, t.name]));
  const used = await s.tx
    .select({ inputId: incentiveCycleInputs.inputId, status: incentiveCycles.status })
    .from(incentiveCycleInputs)
    .innerJoin(incentiveCycles, eq(incentiveCycles.id, incentiveCycleInputs.cycleId))
    .where(
      inArray(
        incentiveCycleInputs.inputId,
        rows.map(({ input }) => input.id),
      ),
    );
  const out: InputRow[] = [];
  for (const { input, schemeName } of rows) {
    const all = [
      ...(input.personId ? [input.personId] : []),
      ...input.shares.map((x) => x.personId),
    ];
    if (all.some((id) => !visible.has(id))) continue;
    const statuses = used.filter((u) => u.inputId === input.id).map((u) => u.status);
    const status = input.voidedAt
      ? 'voided'
      : statuses.includes('paid')
        ? 'paid'
        : statuses.length > 0
          ? 'in_cycle'
          : 'open';
    out.push({
      id: input.id,
      schemeId: input.schemeId,
      schemeName,
      measure: input.measureKey.endsWith('_target') ? 'target' : 'value',
      measureKey: input.measureKey,
      personId: input.personId,
      personName: input.personId ? (names.get(input.personId)?.fullName ?? null) : null,
      team: input.departmentId ? (teamName.get(input.departmentId) ?? null) : null,
      ref: input.ref,
      periodFrom: input.periodFrom,
      periodTo: input.periodTo,
      occurredOn: input.occurredOn,
      value: formatMilli(input.valueMilli),
      shares: input.shares.map((x) => ({
        personId: x.personId,
        name: names.get(x.personId)?.fullName ?? '',
        bps: x.bps ?? null,
        role: x.role ?? null,
      })),
      evidence: input.evidence,
      source: input.source,
      enteredOn: input.enteredOn,
      status,
      voidReason: input.voidReason,
    });
  }
  return out;
}

/** The people an input form may offer: those the caller may enter inputs for. */
export async function inputPeople(s: ScopedSession): Promise<{ id: string; name: string }[]> {
  requirePermission(s, p['incentives.input.enter']);
  const all = await s.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.active, true)))
    .orderBy(people.fullName);
  const visible = await visiblePeople(
    s,
    all.map((x) => x.id),
    p['incentives.input.enter'],
  );
  return all.filter((x) => visible.has(x.id));
}
