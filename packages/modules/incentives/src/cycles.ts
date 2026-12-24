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
  incentiveStatements,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { AUDIT } from './constants';
import {
  orgToday,
  ownPerson,
  personLines,
  requirePermission,
  trustedSession,
  visiblePeople,
} from './context';
import { incentivePermissions as p } from './permissions';
import {
  addDays,
  computeCycle,
  cycleAfter,
  cycleCapPaise,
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
              where ci.input_id = ${incentiveInputs.id} and c.status in ('paid', 'closed'))`,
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

/** The cycle's dates as the scheme's approved versions give them now (a version approved later may cut it). */
export async function periodNow(s: ScopedSession, cycle: CycleRow): Promise<Cycle | null> {
  const scheme = await schemeRow(s, cycle.schemeId);
  return cycleContaining(cycle.periodFrom, await cycleRules(s, scheme));
}

/** True when a version approved after the cycle was opened moves its dates. */
export async function periodChanged(s: ScopedSession, cycle: CycleRow): Promise<boolean> {
  if (!['draft', 'computed', 'verified'].includes(cycle.status)) return false;
  const now = await periodNow(s, cycle);
  return (
    now === null ||
    now.from !== cycle.periodFrom ||
    now.to !== cycle.periodTo ||
    now.days !== cycle.days ||
    now.naturalDays !== cycle.naturalDays
  );
}

export async function assertPeriodUnchanged(s: ScopedSession, cycle: CycleRow): Promise<void> {
  if (await periodChanged(s, cycle)) throw new ConflictError('errors.incentives.periodChanged');
}

/** Lines of the cycle that pay the person something, as the "pays you" checks count them. */
export async function paysPerson(
  s: ScopedSession,
  cycleId: string,
  personId: string,
): Promise<boolean> {
  const [row] = await s.tx
    .select({ id: incentiveLines.id })
    .from(incentiveLines)
    .where(
      and(
        eq(incentiveLines.orgId, s.actor.orgId),
        eq(incentiveLines.cycleId, cycleId),
        eq(incentiveLines.personId, personId),
        sql`${incentiveLines.amountPaise} > 0`,
      ),
    )
    .limit(1);
  return row !== undefined;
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
  await assertPeriodUnchanged(s, cycle);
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

  // The people: everyone employed in the window, plus anyone the inputs name.
  const windowFrom = minDate(cyc.from, lateFacts.map((f) => f.occurredOn).sort()[0] ?? cyc.from);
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
    [...currentFacts, ...lateFacts].flatMap((f) => [
      ...(f.personId ? [f.personId] : []),
      ...f.shares.map((x) => x.personId),
    ]),
  );
  const candidates = [...new Set([...employed.map((e) => e.personId)])];
  const seats = await seatFacts(s, candidates, windowFrom, cyc.to);

  // What each person earned from this scheme earlier in the cap year (paid lines, adjustments too).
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
        inArray(incentiveCycles.status, ['paid', 'closed']),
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
  const result = computeCycle({ terms, cycle: cyc, people, inputs: currentFacts });

  // Replace the lines and the snapshot of inputs.
  await s.tx.delete(incentiveLines).where(eq(incentiveLines.cycleId, cycle.id));
  await s.tx.delete(incentiveCycleInputs).where(eq(incentiveCycleInputs.cycleId, cycle.id));
  const byId = new Map(people.map((x) => [x.personId, x]));
  const earning = new Map<string, bigint>();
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
    earning.set(r.personId, r.amountPaise);
    count += 1;
  }

  // A late input for a cycle already paid (or closed): what it adds, worked on the terms of that
  // cycle, arrives here as an adjustment line. An input that adds nothing is left open, not used up.
  const applied = new Set<string>();
  if (lateFacts.length > 0) {
    const priors = await s.tx
      .select()
      .from(incentiveCycles)
      .where(
        and(
          eq(incentiveCycles.orgId, s.actor.orgId),
          eq(incentiveCycles.schemeId, scheme.id),
          inArray(incentiveCycles.status, ['paid', 'closed']),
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
          inArray(incentiveCycles.status, ['paid', 'closed']),
        ),
      );
    const everUsed = used.map((u) => fromJson<InputFact>(u.snapshot));
    for (const prior of priors) {
      const here = lateFacts.filter(
        (f) => f.occurredOn >= prior.periodFrom && f.occurredOn <= prior.periodTo,
      );
      if (here.length === 0 || !prior.terms) continue;
      const priorTerms = fromJson<SchemeTerms>(prior.terms);
      const priorCycle: Cycle = {
        from: prior.periodFrom,
        to: prior.periodTo,
        days: prior.days,
        naturalDays: prior.naturalDays,
      };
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
      // What each person already has from that cycle: its earning and the adjustments paid since.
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
      let adj: Map<string, { amountPaise: bigint; steps: Step[] }>;
      if (eventKind) {
        // Priced on the terms in force when the cycle of its date was paid, not today's.
        const late = computeCycle({ terms: priorTerms, cycle: priorCycle, people, inputs: here });
        adj = new Map(
          late.people
            .filter((r) => r.amountPaise > 0n)
            .map((r) => [r.personId, { amountPaise: r.amountPaise, steps: r.steps }] as const),
        );
      } else {
        adj = lateAdjustments(
          {
            terms: priorTerms,
            cycle: priorCycle,
            people: priorLines.filter((l) => l.facts).map((l) => fromJson<PersonFacts>(l.facts)),
            inputs: everUsed.filter(
              (f) => f.occurredOn >= prior.periodFrom && f.occurredOn <= prior.periodTo,
            ),
          },
          here,
          paid,
        );
      }
      // A late input never takes a person past the cap of the cycle it belongs to: what that cycle
      // already paid them counts against its cap.
      const cycleCap = cycleCapPaise(priorTerms, priorCycle);
      if (cycleCap > 0n)
        for (const [personId, a] of adj) {
          const had = paid.get(personId) ?? 0n;
          const left = cycleCap > had ? cycleCap - had : 0n;
          if (a.amountPaise > left)
            adj.set(personId, {
              amountPaise: left,
              steps: [...a.steps, { code: 'cap.cycle', params: { capPaise: cycleCap.toString() } }],
            });
        }
      for (const [personId, a] of adj) {
        // The yearly cap is applied once over what is paid this year, this cycle's earning and its
        // adjustments together.
        let amount = a.amountPaise;
        const steps = [...a.steps];
        if (terms.capPerYearPaise > 0n) {
          const used = (earned.get(personId) ?? 0n) + (earning.get(personId) ?? 0n);
          const left = terms.capPerYearPaise > used ? terms.capPerYearPaise - used : 0n;
          if (amount > left) {
            amount = left;
            steps.push({
              code: 'cap.year',
              params: { remainingPaise: left.toString(), year: terms.capYear },
            });
          }
        }
        // An input that adds nothing (the year's cap is reached) is not used up: it stays open.
        if (amount === 0n) continue;
        for (const f of here)
          if (
            f.personId === personId ||
            f.shares.some((x) => x.personId === personId) ||
            (f.personId === null && f.team !== null && f.team === byId.get(personId)?.team)
          )
            applied.add(f.id);
        earning.set(personId, (earning.get(personId) ?? 0n) + amount);
        await s.tx.insert(incentiveLines).values({
          orgId: s.actor.orgId,
          cycleId: cycle.id,
          personId,
          kind: 'adjustment',
          adjustsCycleId: prior.id,
          legalEntityId:
            priorLines.find((l) => l.personId === personId)?.legalEntityId ??
            seats.get(personId)?.legalEntityId ??
            null,
          amountPaise: amount,
          rawPaise: a.amountPaise,
          steps: [
            { code: 'late.for', params: { serial: prior.serial } },
            ...steps.filter((x) => x.code !== 'result'),
            { code: 'result', params: { amountPaise: amount.toString() } },
          ],
        });
      }
    }
  }

  // Retention: a leaver within the clawback period owes the award back.
  if (kind === 'retention') await addClawbacks(s, scheme, cycle, cyc);

  for (const f of [...currentFacts, ...lateFacts.filter((x) => applied.has(x.id))]) {
    await s.tx.insert(incentiveCycleInputs).values({
      orgId: s.actor.orgId,
      cycleId: cycle.id,
      inputId: f.id,
      late: f.late,
      snapshot: toJson(f),
    });
  }

  const me = await ownPersonIdOrNull(s);
  if (me !== null && (await paysPerson(s, cycle.id, me)))
    throw new ValidationError('errors.incentives.stage.ownPayout');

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
  const moved = await periodChanged(s, cycle);
  const pays = lines.some((l) => l.amountPaise > 0n);
  const stuck =
    cycle.status === 'approved'
      ? lines
          .filter(
            (l) =>
              l.kind !== 'clawback' &&
              l.amountPaise > 0n &&
              l.paidRunId === null &&
              l.claimedRef === null &&
              l.releaseApprovedBy === null &&
              visible.has(l.personId),
          )
          .map((l) => ({
            lineId: l.id,
            personId: l.personId,
            name: names.get(l.personId)?.fullName ?? '',
            kind: l.kind,
            amountPaise: l.amountPaise.toString(),
            requested: l.releaseRequestedBy !== null,
            reason: l.releaseReason,
            requestedByMe: l.releaseRequestedBy !== null && l.releaseRequestedBy === s.actor.userId,
          }))
      : [];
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
    periodChanged: moved,
    zero: cycle.status === 'computed' && !pays,
    closedReason: cycle.closedReason,
    stuck,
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

// ---------------------------------------------------------------------------------- finishing a cycle

/**
 * Marks an approved cycle paid once every earning and adjustment line is taken: paid by a run, released
 * from payroll by two people or taken over by a settlement. A clawback never holds a cycle (it goes on
 * being recovered, by payroll or by the settlement of a leaver). Statements are queued for the people
 * payroll paid. Returns whether the cycle became paid.
 */
export async function settleCycleIfComplete(
  s: ScopedSession,
  cycleId: string,
  on: string,
): Promise<boolean> {
  const t = trustedSession(s);
  const [cycle] = await t.tx
    .select()
    .from(incentiveCycles)
    .where(and(eq(incentiveCycles.orgId, s.actor.orgId), eq(incentiveCycles.id, cycleId)))
    .for('update');
  if (!cycle || cycle.status !== 'approved') return false;
  const [open] = await t.tx
    .select({ id: incentiveLines.id })
    .from(incentiveLines)
    .where(
      and(
        eq(incentiveLines.cycleId, cycleId),
        ne(incentiveLines.kind, 'clawback'),
        sql`${incentiveLines.amountPaise} > 0`,
        isNull(incentiveLines.paidRunId),
        isNull(incentiveLines.releaseApprovedBy),
        isNull(incentiveLines.claimedRef),
      ),
    )
    .limit(1);
  if (open) return false;
  await t.tx
    .update(incentiveCycles)
    .set({ status: 'paid', paidOn: on })
    .where(eq(incentiveCycles.id, cycleId));
  const payees = await t.tx
    .selectDistinct({ personId: incentiveLines.personId })
    .from(incentiveLines)
    .where(
      and(
        eq(incentiveLines.cycleId, cycleId),
        inArray(incentiveLines.kind, ['earning', 'adjustment']),
        sql`${incentiveLines.amountPaise} > 0`,
        sql`${incentiveLines.paidRunId} is not null`,
      ),
    );
  if (payees.length > 0)
    await t.tx
      .insert(incentiveStatements)
      .values(payees.map((x) => ({ orgId: s.actor.orgId, cycleId, personId: x.personId })))
      .onConflictDoNothing();
  await writeEvent(s, cycleId, 'paid', { from: 'approved', to: 'paid' });
  await s.audit({
    action: 'incentives.cycle.paid',
    entityType: AUDIT.cycle,
    entityId: cycleId,
    before: { status: 'approved' },
    after: { status: 'paid' },
  });
  return true;
}

/**
 * Closes a computed cycle that has nothing to pay (a month without sales, a retention cycle before its
 * date), by a second person who gives the reason, so the scheme's next period can open. Needs
 * `incentives.cycle.approve`; never the person who computed it.
 */
export async function closeZeroCycle(
  s: ScopedSession,
  input: { cycleId: string; reason: string },
): Promise<void> {
  requirePermission(s, p['incentives.cycle.approve']);
  const reason = input.reason.trim();
  if (reason.length < 3) throw new ValidationError('errors.incentives.commentRequired');
  const cycle = await cycleRow(s, input.cycleId, { lock: true });
  if (cycle.status !== 'computed') throw new ConflictError('errors.incentives.notComputed');
  if (!s.actor.userId) throw new AccessDeniedError();
  if (cycle.preparedBy === s.actor.userId)
    throw new AccessDeniedError('errors.incentives.stage.approverActedBefore');
  if (await isStale(s, cycle)) throw new ConflictError('errors.incentives.stale');
  await assertPeriodUnchanged(s, cycle);
  const [pays] = await s.tx
    .select({ id: incentiveLines.id })
    .from(incentiveLines)
    .where(and(eq(incentiveLines.cycleId, cycle.id), sql`${incentiveLines.amountPaise} > 0`))
    .limit(1);
  if (pays) throw new ConflictError('errors.incentives.notZero');
  await trustedSession(s)
    .tx.update(incentiveCycles)
    .set({
      status: 'closed',
      approvedBy: s.actor.userId,
      approvedAt: new Date(),
      closedReason: reason,
    })
    .where(and(eq(incentiveCycles.id, cycle.id), eq(incentiveCycles.status, 'computed')));
  await writeEvent(s, cycle.id, 'closed', { from: 'computed', to: 'closed', note: reason });
  await s.audit({
    action: 'incentives.cycle.close',
    entityType: AUDIT.cycle,
    entityId: cycle.id,
    before: { status: 'computed' },
    after: { status: 'closed', reason },
  });
}

/** Cancels a draft or computed cycle (for instance after a new version moved its dates), so it can be opened again. */
export async function cancelCycle(
  s: ScopedSession,
  input: { cycleId: string; reason: string },
): Promise<void> {
  requirePermission(s, p['incentives.cycle.prepare']);
  const reason = input.reason.trim();
  if (reason.length < 3) throw new ValidationError('errors.incentives.commentRequired');
  const cycle = await cycleRow(s, input.cycleId, { lock: true });
  if (cycle.status !== 'draft' && cycle.status !== 'computed')
    throw new ConflictError('errors.incentives.cannotCancel');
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
  await trustedSession(s)
    .tx.update(incentiveCycles)
    .set({ status: 'cancelled', closedReason: reason })
    .where(eq(incentiveCycles.id, cycle.id));
  await writeEvent(s, cycle.id, 'cancelled', { from: cycle.status, to: 'cancelled', note: reason });
  await s.audit({
    action: 'incentives.cycle.cancel',
    entityType: AUDIT.cycle,
    entityId: cycle.id,
    before: { status: cycle.status },
    after: { status: 'cancelled', reason },
  });
}

async function unpaidLine(s: ScopedSession, lineId: string) {
  const [row] = await s.tx
    .select({ line: incentiveLines, cycle: incentiveCycles })
    .from(incentiveLines)
    .innerJoin(incentiveCycles, eq(incentiveCycles.id, incentiveLines.cycleId))
    .where(and(eq(incentiveLines.orgId, s.actor.orgId), eq(incentiveLines.id, lineId)))
    .for('update', { of: incentiveLines });
  if (!row) throw new NotFoundError();
  const { line, cycle } = row;
  if (
    cycle.status !== 'approved' ||
    line.kind === 'clawback' ||
    line.amountPaise <= 0n ||
    line.paidRunId !== null ||
    line.claimedRef !== null ||
    line.releaseApprovedBy !== null
  )
    throw new ConflictError('errors.incentives.notReleasable');
  return { line, cycle };
}

/** Asks for a line no payroll run can take to leave payroll; another person approves. Needs `incentives.cycle.prepare`. */
export async function requestRelease(
  s: ScopedSession,
  input: { lineId: string; reason: string },
): Promise<void> {
  requirePermission(s, p['incentives.cycle.prepare']);
  const reason = input.reason.trim();
  if (reason.length < 3) throw new ValidationError('errors.incentives.commentRequired');
  const { line, cycle } = await unpaidLine(s, input.lineId);
  const me = await ownPersonIdOrNull(s);
  if (me !== null && me === line.personId)
    throw new AccessDeniedError('errors.incentives.stage.ownPayout');
  await trustedSession(s)
    .tx.update(incentiveLines)
    .set({ releaseRequestedBy: s.actor.userId, releaseReason: reason })
    .where(eq(incentiveLines.id, line.id));
  await writeEvent(s, cycle.id, 'release_requested', { note: reason });
  await s.audit({
    action: 'incentives.line.release_request',
    entityType: AUDIT.line,
    entityId: line.id,
    after: { cycleId: cycle.id, reason },
  });
}

/**
 * A second person approves it: the line leaves payroll and stays owed to the person (it is reported
 * by `incentivesDue` for a settlement), and no longer holds the cycle. Needs `incentives.cycle.approve`.
 */
export async function approveRelease(s: ScopedSession, input: { lineId: string }): Promise<void> {
  requirePermission(s, p['incentives.cycle.approve']);
  const { line, cycle } = await unpaidLine(s, input.lineId);
  if (!line.releaseRequestedBy) throw new ConflictError('errors.incentives.notReleasable');
  if (line.releaseRequestedBy === s.actor.userId)
    throw new AccessDeniedError('errors.incentives.stage.approverActedBefore');
  const me = await ownPersonIdOrNull(s);
  if (me !== null && me === line.personId)
    throw new AccessDeniedError('errors.incentives.stage.ownPayout');
  const today = await orgToday(s.tx, s.actor.orgId);
  await trustedSession(s)
    .tx.update(incentiveLines)
    .set({ releaseApprovedBy: s.actor.userId, releasedOn: today })
    .where(eq(incentiveLines.id, line.id));
  await writeEvent(s, cycle.id, 'released', { note: line.releaseReason });
  await s.audit({
    action: 'incentives.line.release',
    entityType: AUDIT.line,
    entityId: line.id,
    after: { cycleId: cycle.id, requestedBy: line.releaseRequestedBy },
  });
  await settleCycleIfComplete(s, cycle.id, today);
}
