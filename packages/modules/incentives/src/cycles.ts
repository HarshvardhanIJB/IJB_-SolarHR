import { createHash } from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, ne, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  departments,
  employments,
  incentiveCycleEvents,
  incentiveCycleInputs,
  incentiveCycles,
  incentiveInputs,
  incentiveLines,
  incentiveSchemes,
} from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { AUDIT } from './constants';
import { orgToday, ownPerson, personLines, requirePermission, visiblePeople } from './context';
import { incentivePermissions as p } from './permissions';
import {
  addDays,
  computeCycle,
  cycleAfter,
  cycleContaining,
  describeTerms,
  eligibleDayCount,
  fromJson,
  lateAdjustments,
  minDate,
  retentionClawbacks,
  toJson,
  yearStart,
  type Cycle,
  type InputFact,
  type Kind,
  type PersonFacts,
  type SchemeTerms,
  type Step,
} from './pure';
import { cycleRules, schemeRow, termsOn, type SchemeRow } from './schemes';
import { seatFacts } from './seats';

export type CycleRow = typeof incentiveCycles.$inferSelect;
type InputRowDb = typeof incentiveInputs.$inferSelect;

const serialOf = (code: string, from: string): string =>
  `INC-${code.toUpperCase()}-${from.slice(2, 4)}${from.slice(5, 7)}${from.slice(8, 10)}`;

export async function writeEvent(
  s: ScopedSession,
  cycleId: string,
  action: string,
  detail: { from?: string | null; to?: string | null; note?: string | null } = {},
): Promise<void> {
  await s.tx.insert(incentiveCycleEvents).values({
    orgId: s.actor.orgId,
    cycleId,
    action,
    fromStatus: detail.from ?? null,
    toStatus: detail.to ?? null,
    actorUserId: s.actor.userId,
    note: detail.note ?? null,
  });
}

export async function cycleRow(
  s: ScopedSession,
  cycleId: string,
  options: { lock?: boolean } = {},
): Promise<CycleRow> {
  const query = s.tx
    .select()
    .from(incentiveCycles)
    .where(and(eq(incentiveCycles.orgId, s.actor.orgId), eq(incentiveCycles.id, cycleId)));
  const [row] = options.lock ? await query.for('update') : await query;
  if (!row) throw new NotFoundError();
  return row;
}

// ---------------------------------------------------------------------------------- creating

/** The next cycle a scheme can open: after the last one, or the first the scheme has. */
export async function nextPeriod(
  s: ScopedSession,
  scheme: SchemeRow,
): Promise<{ cycle: Cycle; first: boolean } | null> {
  const rules = await cycleRules(s, scheme);
  if (rules.length === 0) return null;
  const [last] = await s.tx
    .select()
    .from(incentiveCycles)
    .where(
      and(
        eq(incentiveCycles.orgId, s.actor.orgId),
        eq(incentiveCycles.schemeId, scheme.id),
        ne(incentiveCycles.status, 'cancelled'),
      ),
    )
    .orderBy(desc(incentiveCycles.periodFrom))
    .limit(1);
  if (!last) {
    const start = [...rules].sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : 1))[0]!;
    const cycle = cycleContaining(start.effectiveFrom, rules);
    return cycle ? { cycle, first: true } : null;
  }
  const cycle = cycleAfter(
    { from: last.periodFrom, to: last.periodTo, days: last.days, naturalDays: last.naturalDays },
    rules,
  );
  return cycle ? { cycle, first: false } : null;
}

/** Opens the scheme's next cycle as a draft. Needs `incentives.cycle.prepare`. */
export async function createCycle(
  s: ScopedSession,
  input: { schemeId: string; route?: 'next_regular' | 'off_cycle' | undefined },
): Promise<{ id: string; serial: string }> {
  requirePermission(s, p['incentives.cycle.prepare']);
  const scheme = await schemeRow(s, input.schemeId);
  const open = await s.tx
    .select({ id: incentiveCycles.id })
    .from(incentiveCycles)
    .where(
      and(
        eq(incentiveCycles.orgId, s.actor.orgId),
        eq(incentiveCycles.schemeId, scheme.id),
        inArray(incentiveCycles.status, ['draft', 'computed', 'verified', 'approved']),
      ),
    );
  if (open.length > 0) throw new ConflictError('errors.incentives.earlierCycleOpen');
  const next = await nextPeriod(s, scheme);
  if (!next) throw new ValidationError('errors.incentives.noVersion');
  const today = await orgToday(s.tx, s.actor.orgId);
  if (next.cycle.to >= today) throw new ConflictError('errors.incentives.periodNotEnded');
  const serial = serialOf(scheme.code, next.cycle.from);
  const [row] = await s.tx
    .insert(incentiveCycles)
    .values({
      orgId: s.actor.orgId,
      schemeId: scheme.id,
      serial,
      periodFrom: next.cycle.from,
      periodTo: next.cycle.to,
      days: next.cycle.days,
      naturalDays: next.cycle.naturalDays,
      route: input.route ?? 'next_regular',
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: incentiveCycles.id });
  await writeEvent(s, row!.id, 'opened', { to: 'draft' });
  await s.audit({
    action: 'incentives.cycle.open',
    entityType: AUDIT.cycle,
    entityId: row!.id,
    after: { serial, from: next.cycle.from, to: next.cycle.to },
  });
  return { id: row!.id, serial };
}

// ---------------------------------------------------------------------------------- inputs of a cycle

interface Gathered {
  current: InputRowDb[];
  late: InputRowDb[];
}

async function gatherInputs(
  s: ScopedSession,
  scheme: SchemeRow,
  cycle: Pick<CycleRow, 'id' | 'periodFrom' | 'periodTo'>,
  earliestVersion: string,
): Promise<Gathered> {
  const base = and(
    eq(incentiveInputs.orgId, s.actor.orgId),
    eq(incentiveInputs.schemeId, scheme.id),
    isNull(incentiveInputs.voidedAt),
  );
  const current = await s.tx
    .select()
    .from(incentiveInputs)
    .where(
      and(
        base,
        gte(incentiveInputs.occurredOn, cycle.periodFrom),
        lte(incentiveInputs.occurredOn, cycle.periodTo),
      ),
    )
    .orderBy(asc(incentiveInputs.id));
  const late = await s.tx
    .select()
    .from(incentiveInputs)
    .where(
      and(
        base,
        lt(incentiveInputs.occurredOn, cycle.periodFrom),
        gte(incentiveInputs.occurredOn, earliestVersion),
        sql`not exists (select 1 from incentive_cycle_inputs ci join incentive_cycles c on c.id = ci.cycle_id
              where ci.input_id = ${incentiveInputs.id} and c.status = 'paid')`,
      ),
    )
    .orderBy(asc(incentiveInputs.id));
  return { current, late };
}

const digestOf = (g: Gathered): string =>
  createHash('sha256')
    .update(`${g.current.map((i) => i.id).join(',')}|${g.late.map((i) => i.id).join(',')}`)
    .digest('hex');

async function earliestVersionDate(s: ScopedSession, scheme: SchemeRow): Promise<string> {
  const rules = await cycleRules(s, scheme);
  return rules.map((r) => r.effectiveFrom).sort()[0] ?? '0001-01-01';
}

/** Whether the inputs changed since the cycle was computed (it must be computed again). */
export async function isStale(s: ScopedSession, cycle: CycleRow): Promise<boolean> {
  if (!cycle.inputsDigest || (cycle.status !== 'computed' && cycle.status !== 'verified'))
    return false;
  const scheme = await schemeRow(s, cycle.schemeId);
  const gathered = await gatherInputs(s, scheme, cycle, await earliestVersionDate(s, scheme));
  return digestOf(gathered) !== cycle.inputsDigest;
}

async function toFacts(s: ScopedSession, rows: InputRowDb[], late: boolean): Promise<InputFact[]> {
  const deptIds = [...new Set(rows.flatMap((r) => (r.departmentId ? [r.departmentId] : [])))];
  const depts = deptIds.length
    ? await s.tx
        .select({ id: departments.id, code: departments.code })
        .from(departments)
        .where(inArray(departments.id, deptIds))
    : [];
  const code = new Map(depts.map((d) => [d.id, d.code]));
  return rows.map((r) => ({
    id: r.id,
    measureKey: r.measureKey,
    personId: r.personId,
    team: r.departmentId ? (code.get(r.departmentId) ?? '') : null,
    ref: r.ref,
    occurredOn: r.occurredOn,
    periodFrom: r.periodFrom,
    periodTo: r.periodTo,
    valueMilli: r.valueMilli,
    shares: r.shares,
    late,
  }));
}

// ---------------------------------------------------------------------------------- computing

async function ownPersonIdOrNull(s: ScopedSession): Promise<string | null> {
  try {
    return (await ownPerson(s)).personId;
  } catch {
    return null;
  }
}

/** Works the cycle on its stored terms and the inputs now. Needs `incentives.cycle.prepare`. */
export async function computeCycleNow(
  s: ScopedSession,
  cycleId: string,
): Promise<{ people: number; totalPaise: string }> {
  requirePermission(s, p['incentives.cycle.prepare']);
  const cycle = await cycleRow(s, cycleId, { lock: true });
  if (cycle.status !== 'draft' && cycle.status !== 'computed')
    throw new ConflictError('errors.incentives.notComputable');
  const [waiting] = await s.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityId, cycle.id),
        eq(approvalRequests.status, 'pending'),
      ),
    );
  if (waiting) throw new ConflictError('errors.incentives.waitingForVerification');
  const scheme = await schemeRow(s, cycle.schemeId);
  const kind = scheme.kind as Kind;
  const found = await termsOn(s, scheme, cycle.periodFrom);
  if (!found) throw new ValidationError('errors.incentives.noVersion');
  const { terms, versionId } = found;
  const cyc: Cycle = {
    from: cycle.periodFrom,
    to: cycle.periodTo,
    days: cycle.days,
    naturalDays: cycle.naturalDays,
  };
  const earliest = await earliestVersionDate(s, scheme);
  const gathered = await gatherInputs(s, scheme, cycle, earliest);
  const eventKind = kind === 'deal' || kind === 'milestone' || kind === 'referral';
  const currentFacts = await toFacts(s, gathered.current, false);
  const lateFacts = await toFacts(s, gathered.late, true);
  const usedFacts = eventKind ? [...currentFacts, ...lateFacts] : currentFacts;

  // The people: everyone employed in the window, plus anyone the inputs name.
  const windowFrom = eventKind
    ? minDate(cyc.from, lateFacts.map((f) => f.occurredOn).sort()[0] ?? cyc.from)
    : cyc.from;
  const employed = await s.tx
    .selectDistinct({ personId: employments.personId })
    .from(employments)
    .where(
      and(
        eq(employments.orgId, s.actor.orgId),
        lte(employments.startDate, cyc.to),
        sql`(${employments.endDate} is null or ${employments.endDate} >= ${windowFrom})`,
      ),
    );
  const named = new Set(
    usedFacts.flatMap((f) => [
      ...(f.personId ? [f.personId] : []),
      ...f.shares.map((x) => x.personId),
    ]),
  );
  const candidates = [...new Set([...employed.map((e) => e.personId)])];
  const seats = await seatFacts(s, candidates, windowFrom, cyc.to);

  // What each person earned from this scheme earlier in the cap year.
  const from = yearStart(cyc.from, terms.capYear);
  const earnedRows = await s.tx
    .select({
      personId: incentiveLines.personId,
      total: sql<string>`coalesce(sum(${incentiveLines.amountPaise}), 0)::text`,
    })
    .from(incentiveLines)
    .innerJoin(incentiveCycles, eq(incentiveCycles.id, incentiveLines.cycleId))
    .where(
      and(
        eq(incentiveLines.orgId, s.actor.orgId),
        eq(incentiveCycles.schemeId, scheme.id),
        eq(incentiveCycles.status, 'paid'),
        gte(incentiveCycles.periodFrom, from),
        lt(incentiveCycles.periodFrom, cyc.from),
        inArray(incentiveLines.kind, ['earning', 'adjustment']),
      ),
    )
    .groupBy(incentiveLines.personId);
  const earned = new Map(earnedRows.map((r) => [r.personId, BigInt(r.total)]));
  const people: PersonFacts[] = candidates.map((personId) => {
    const seat = seats.get(personId)!;
    return {
      personId,
      employeeCode: seat.employeeCode,
      segments: seat.segments,
      noticeFrom: seat.noticeFrom,
      team: seat.team,
      earnedThisYearPaise: earned.get(personId) ?? 0n,
    };
  });
  const result = computeCycle({ terms, cycle: cyc, people, inputs: usedFacts });

  // Replace the lines and the snapshot of inputs.
  await s.tx.delete(incentiveLines).where(eq(incentiveLines.cycleId, cycle.id));
  await s.tx.delete(incentiveCycleInputs).where(eq(incentiveCycleInputs.cycleId, cycle.id));
  const byId = new Map(people.map((x) => [x.personId, x]));
  let count = 0;
  for (const r of result.people) {
    const facts = byId.get(r.personId)!;
    const days = eligibleDayCount(terms, cyc, facts);
    if (r.amountPaise === 0n && days === 0 && !named.has(r.personId)) continue;
    await s.tx.insert(incentiveLines).values({
      orgId: s.actor.orgId,
      cycleId: cycle.id,
      personId: r.personId,
      kind: 'earning',
      legalEntityId: seats.get(r.personId)?.legalEntityId ?? null,
      amountPaise: r.amountPaise,
      rawPaise: r.rawPaise,
      steps: r.steps,
      facts: toJson(facts),
    });
    count += 1;
  }

  // A late input for a paid cycle: the difference arrives here as an adjustment line.
  if (!eventKind && lateFacts.length > 0) {
    const paidCycles = await s.tx
      .select()
      .from(incentiveCycles)
      .where(
        and(
          eq(incentiveCycles.orgId, s.actor.orgId),
          eq(incentiveCycles.schemeId, scheme.id),
          eq(incentiveCycles.status, 'paid'),
        ),
      );
    const used = await s.tx
      .select({ snapshot: incentiveCycleInputs.snapshot })
      .from(incentiveCycleInputs)
      .innerJoin(incentiveCycles, eq(incentiveCycles.id, incentiveCycleInputs.cycleId))
      .where(
        and(
          eq(incentiveCycleInputs.orgId, s.actor.orgId),
          eq(incentiveCycles.schemeId, scheme.id),
          eq(incentiveCycles.status, 'paid'),
        ),
      );
    const everUsed = used.map((u) => fromJson<InputFact>(u.snapshot));
    for (const prior of paidCycles) {
      const here = lateFacts.filter(
        (f) => f.occurredOn >= prior.periodFrom && f.occurredOn <= prior.periodTo,
      );
      if (here.length === 0 || !prior.terms) continue;
      const priorLines = await s.tx
        .select()
        .from(incentiveLines)
        .where(
          and(
            eq(incentiveLines.orgId, s.actor.orgId),
            eq(incentiveLines.cycleId, prior.id),
            eq(incentiveLines.kind, 'earning'),
          ),
        );
      const adjusted = await s.tx
        .select()
        .from(incentiveLines)
        .where(
          and(
            eq(incentiveLines.orgId, s.actor.orgId),
            eq(incentiveLines.adjustsCycleId, prior.id),
            ne(incentiveLines.cycleId, cycle.id),
            eq(incentiveLines.kind, 'adjustment'),
          ),
        );
      const paid = new Map<string, bigint>();
      for (const l of [...priorLines, ...adjusted])
        paid.set(l.personId, (paid.get(l.personId) ?? 0n) + l.amountPaise);
      const priorPeople = priorLines
        .filter((l) => l.facts)
        .map((l) => fromJson<PersonFacts>(l.facts));
      const priorInputs = everUsed.filter(
        (f) => f.occurredOn >= prior.periodFrom && f.occurredOn <= prior.periodTo,
      );
      const adj = lateAdjustments(
        {
          terms: fromJson<SchemeTerms>(prior.terms),
          cycle: {
            from: prior.periodFrom,
            to: prior.periodTo,
            days: prior.days,
            naturalDays: prior.naturalDays,
          },
          people: priorPeople,
          inputs: priorInputs,
        },
        here,
        paid,
      );
      for (const [personId, a] of adj) {
        await s.tx.insert(incentiveLines).values({
          orgId: s.actor.orgId,
          cycleId: cycle.id,
          personId,
          kind: 'adjustment',
          adjustsCycleId: prior.id,
          legalEntityId: priorLines.find((l) => l.personId === personId)?.legalEntityId ?? null,
          amountPaise: a.amountPaise,
          rawPaise: a.amountPaise,
          steps: [
            { code: 'late.for', params: { serial: prior.serial } },
            ...a.steps,
            { code: 'result', params: { amountPaise: a.amountPaise.toString() } },
          ],
        });
      }
    }
  }

  // Retention: a leaver within the clawback period owes the award back.
  if (kind === 'retention') await addClawbacks(s, scheme, cycle, cyc);

  for (const f of usedFacts.length > 0 || lateFacts.length > 0
    ? [...currentFacts, ...lateFacts]
    : []) {
    await s.tx.insert(incentiveCycleInputs).values({
      orgId: s.actor.orgId,
      cycleId: cycle.id,
      inputId: f.id,
      late: f.late,
      snapshot: toJson(f),
    });
  }

  const me = await ownPersonIdOrNull(s);
  if (me !== null) {
    const own = await s.tx
      .select({ id: incentiveLines.id })
      .from(incentiveLines)
      .where(and(eq(incentiveLines.cycleId, cycle.id), eq(incentiveLines.personId, me)));
    if (own.length > 0) throw new ValidationError('errors.incentives.stage.ownPayout');
  }

  await s.tx
    .update(incentiveCycles)
    .set({
      status: 'computed',
      versionIds: [versionId],
      terms: toJson(terms),
      inputsDigest: digestOf(gathered),
      computeCount: cycle.computeCount + 1,
      computedAt: new Date(),
      preparedBy: s.actor.userId,
      sentBackReason: null,
      verifiedBy: null,
      verifiedAt: null,
      approvedBy: null,
      approvedAt: null,
      updatedBy: s.actor.userId,
    })
    .where(eq(incentiveCycles.id, cycle.id));
  await writeEvent(s, cycle.id, 'computed', { from: cycle.status, to: 'computed' });
  await s.audit({
    action: 'incentives.cycle.compute',
    entityType: AUDIT.cycle,
    entityId: cycle.id,
    before: { status: cycle.status },
    after: { status: 'computed', people: count, versionId },
  });
  const [sum] = await s.tx
    .select({
      total: sql<string>`coalesce(sum(${incentiveLines.amountPaise}) filter (where ${incentiveLines.kind} <> 'clawback'), 0)::text`,
    })
    .from(incentiveLines)
    .where(eq(incentiveLines.cycleId, cycle.id));
  return { people: count, totalPaise: sum?.total ?? '0' };
}

/** Clawback lines for retention awards of people who left within the period (recoveries, never added to what is earned). */
async function addClawbacks(
  s: ScopedSession,
  scheme: SchemeRow,
  cycle: CycleRow,
  cyc: Cycle,
): Promise<void> {
  const awards = await s.tx
    .select({ line: incentiveLines, cycle: incentiveCycles })
    .from(incentiveLines)
    .innerJoin(incentiveCycles, eq(incentiveCycles.id, incentiveLines.cycleId))
    .where(
      and(
        eq(incentiveLines.orgId, s.actor.orgId),
        eq(incentiveCycles.schemeId, scheme.id),
        eq(incentiveCycles.status, 'paid'),
        eq(incentiveLines.kind, 'earning'),
        sql`${incentiveLines.amountPaise} > 0`,
      ),
    );
  if (awards.length === 0) return;
  const taken = await s.tx
    .select({ personId: incentiveLines.personId, adjusts: incentiveLines.adjustsCycleId })
    .from(incentiveLines)
    .innerJoin(incentiveCycles, eq(incentiveCycles.id, incentiveLines.cycleId))
    .where(
      and(
        eq(incentiveLines.orgId, s.actor.orgId),
        eq(incentiveCycles.schemeId, scheme.id),
        eq(incentiveLines.kind, 'clawback'),
        ne(incentiveLines.cycleId, cycle.id),
        ne(incentiveCycles.status, 'cancelled'),
      ),
    );
  const done = new Set(taken.map((t) => `${t.personId}|${t.adjusts}`));
  const ids = [...new Set(awards.map((a) => a.line.personId))];
  const earliest = awards.map((a) => a.cycle.periodFrom).sort()[0]!;
  const seats = await seatFacts(s, ids, earliest, cyc.to);
  for (const { line, cycle: awardCycle } of awards) {
    if (!awardCycle.terms) continue;
    const t = fromJson<SchemeTerms>(awardCycle.terms).retention;
    if (!t) continue;
    const exit = seats.get(line.personId)?.exitDate ?? null;
    const due = retentionClawbacks(
      [{ awardedOn: t.until, amountPaise: line.amountPaise }],
      exit,
      t.clawbackDays,
    );
    if (due.length === 0 || done.has(`${line.personId}|${awardCycle.id}`)) continue;
    await s.tx.insert(incentiveLines).values({
      orgId: s.actor.orgId,
      cycleId: cycle.id,
      personId: line.personId,
      kind: 'clawback',
      adjustsCycleId: awardCycle.id,
      legalEntityId: line.legalEntityId,
      amountPaise: line.amountPaise,
      rawPaise: line.amountPaise,
      steps: [
        {
          code: 'clawback',
          params: {
            awardedOn: t.until,
            leftOn: exit ?? '',
            amountPaise: line.amountPaise.toString(),
          },
        },
      ],
    });
  }
}

// ---------------------------------------------------------------------------------- reading

export interface CycleListRow {
  id: string;
  serial: string;
  schemeId: string;
  schemeName: string;
  periodFrom: string;
  periodTo: string;
  status: CycleRow['status'];
  route: CycleRow['route'];
  people: number;
  totalPaise: string;
}

const money = (n: bigint | string | null | undefined): string => (n ?? 0n).toString();

export async function listCycles(
  s: ScopedSession,
  filter: { schemeId?: string | undefined; status?: string | undefined } = {},
): Promise<CycleListRow[]> {
  requirePermission(s, p['incentives.cycle.read']);
  const rows = await s.tx
    .select({ cycle: incentiveCycles, schemeName: incentiveSchemes.name })
    .from(incentiveCycles)
    .innerJoin(incentiveSchemes, eq(incentiveSchemes.id, incentiveCycles.schemeId))
    .where(
      and(
        eq(incentiveCycles.orgId, s.actor.orgId),
        filter.schemeId ? eq(incentiveCycles.schemeId, filter.schemeId) : undefined,
        filter.status ? eq(incentiveCycles.status, filter.status) : undefined,
      ),
    )
    .orderBy(desc(incentiveCycles.periodFrom), asc(incentiveSchemes.name))
    .limit(300);
  if (rows.length === 0) return [];
  const sums = await s.tx
    .select({
      cycleId: incentiveLines.cycleId,
      people: sql<number>`count(distinct ${incentiveLines.personId})::int`,
      total: sql<string>`coalesce(sum(${incentiveLines.amountPaise}) filter (where ${incentiveLines.kind} <> 'clawback'), 0)::text`,
    })
    .from(incentiveLines)
    .where(
      inArray(
        incentiveLines.cycleId,
        rows.map((r) => r.cycle.id),
      ),
    )
    .groupBy(incentiveLines.cycleId);
  const sumOf = new Map(sums.map((x) => [x.cycleId, x]));
  return rows.map(({ cycle, schemeName }) => ({
    id: cycle.id,
    serial: cycle.serial,
    schemeId: cycle.schemeId,
    schemeName,
    periodFrom: cycle.periodFrom,
    periodTo: cycle.periodTo,
    status: cycle.status,
    route: cycle.route,
    people: sumOf.get(cycle.id)?.people ?? 0,
    totalPaise: money(sumOf.get(cycle.id)?.total),
  }));
}

export interface CyclePersonRow {
  personId: string;
  name: string;
  employeeCode: string | null;
  earningPaise: string;
  adjustmentPaise: string;
  clawbackPaise: string;
  netPaise: string;
  paid: boolean;
}

export async function getCycle(s: ScopedSession, cycleId: string) {
  requirePermission(s, p['incentives.cycle.read']);
  const cycle = await cycleRow(s, cycleId);
  const scheme = await schemeRow(s, cycle.schemeId);
  const lines = await s.tx
    .select()
    .from(incentiveLines)
    .where(and(eq(incentiveLines.orgId, s.actor.orgId), eq(incentiveLines.cycleId, cycle.id)));
  const ids = [...new Set(lines.map((l) => l.personId))];
  const visible = await visiblePeople(s, ids, p['incentives.cycle.read']);
  const names = await personLines(s, ids);
  const rows: CyclePersonRow[] = [];
  for (const id of ids.filter((x) => visible.has(x))) {
    const mine = lines.filter((l) => l.personId === id);
    const sum = (kind: string) =>
      mine.filter((l) => l.kind === kind).reduce((n, l) => n + l.amountPaise, 0n);
    const earning = sum('earning');
    const adjustment = sum('adjustment');
    const clawback = sum('clawback');
    rows.push({
      personId: id,
      name: names.get(id)?.fullName ?? '',
      employeeCode: names.get(id)?.employeeCode ?? null,
      earningPaise: earning.toString(),
      adjustmentPaise: adjustment.toString(),
      clawbackPaise: clawback.toString(),
      netPaise: (earning + adjustment - clawback).toString(),
      paid: mine.every((l) => l.paidRunId !== null),
    });
  }
  rows.sort((a, b) => (a.name < b.name ? -1 : 1));
  const events = await s.tx
    .select()
    .from(incentiveCycleEvents)
    .where(
      and(
        eq(incentiveCycleEvents.orgId, s.actor.orgId),
        eq(incentiveCycleEvents.cycleId, cycle.id),
      ),
    )
    .orderBy(asc(incentiveCycleEvents.at));
  const actorNames = await personLinesByUser(
    s,
    events.map((e) => e.actorUserId),
  );
  const stale = await isStale(s, cycle);
  const [open] = await s.tx
    .select({ entityType: approvalRequests.entityType })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityId, cycle.id),
        eq(approvalRequests.status, 'pending'),
      ),
    );
  /** The stage a request is waiting at: someone else has to act. */
  const awaiting =
    open?.entityType === 'incentives.cycle_verification'
      ? ('verification' as const)
      : open?.entityType === 'incentives.cycle_approval'
        ? ('approval' as const)
        : null;
  const terms = cycle.terms ? fromJson<SchemeTerms>(cycle.terms) : null;
  return {
    id: cycle.id,
    serial: cycle.serial,
    schemeId: scheme.id,
    schemeName: scheme.name,
    kind: scheme.kind as Kind,
    periodFrom: cycle.periodFrom,
    periodTo: cycle.periodTo,
    days: cycle.days,
    naturalDays: cycle.naturalDays,
    status: cycle.status,
    route: cycle.route,
    stale,
    awaiting,
    computeCount: cycle.computeCount,
    sentBackReason: cycle.sentBackReason,
    preparedBy: cycle.preparedBy,
    verifiedBy: cycle.verifiedBy,
    approvedBy: cycle.approvedBy,
    paidOn: cycle.paidOn,
    versionIds: cycle.versionIds,
    rule: terms ? describeTerms(terms) : [],
    people: rows,
    totalPaise: rows.reduce((n, r) => n + BigInt(r.netPaise), 0n).toString(),
    events: events.map((e) => ({
      id: e.id,
      action: e.action,
      from: e.fromStatus,
      to: e.toStatus,
      by: e.actorUserId ? (actorNames.get(e.actorUserId) ?? '') : '',
      note: e.note,
      at: e.at.toISOString(),
    })),
  };
}

async function personLinesByUser(
  s: ScopedSession,
  userIds: readonly (string | null)[],
): Promise<Map<string, string>> {
  const ids = [...new Set(userIds.filter((x): x is string => x !== null))];
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  const rows = await s.tx.execute<{ user_id: string; full_name: string }>(
    sql`select user_id, full_name from people where org_id = ${s.actor.orgId}::uuid and user_id in (${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`,
  );
  for (const r of rows.rows) out.set(r.user_id, r.full_name);
  return out;
}

/** The working behind one person's amount in a cycle: lines, rule, and the inputs that fed it. */
export async function getCycleLine(s: ScopedSession, cycleId: string, personId: string) {
  requirePermission(s, p['incentives.cycle.read']);
  const cycle = await cycleRow(s, cycleId);
  const visible = await visiblePeople(s, [personId], p['incentives.cycle.read']);
  if (!visible.has(personId)) throw new NotFoundError();
  const lines = await s.tx
    .select()
    .from(incentiveLines)
    .where(
      and(
        eq(incentiveLines.orgId, s.actor.orgId),
        eq(incentiveLines.cycleId, cycle.id),
        eq(incentiveLines.personId, personId),
      ),
    )
    .orderBy(asc(incentiveLines.kind));
  const names = await personLines(s, [personId]);
  const snapshots = await s.tx
    .select({ snapshot: incentiveCycleInputs.snapshot, late: incentiveCycleInputs.late })
    .from(incentiveCycleInputs)
    .where(eq(incentiveCycleInputs.cycleId, cycle.id));
  const facts = snapshots.map((x) => fromJson<InputFact>(x.snapshot));
  const mine = lines.find((l) => l.kind === 'earning' && l.facts);
  const team = mine ? fromJson<PersonFacts>(mine.facts).team : null;
  const own = facts.filter(
    (f) =>
      f.personId === personId ||
      f.shares.some((x) => x.personId === personId) ||
      (f.personId === null && f.team !== null && f.team === team),
  );
  return {
    cycleId: cycle.id,
    serial: cycle.serial,
    status: cycle.status,
    personId,
    name: names.get(personId)?.fullName ?? '',
    lines: lines.map((l) => ({
      id: l.id,
      kind: l.kind,
      amountPaise: l.amountPaise.toString(),
      steps: l.steps as Step[],
      paidOn: l.paidOn,
    })),
    inputs: own.map((f) => ({
      id: f.id,
      measureKey: f.measureKey,
      ref: f.ref,
      occurredOn: f.occurredOn,
      valueMilli: f.valueMilli.toString(),
      late: f.late,
      team: f.team,
    })),
  };
}

export { addDays };
