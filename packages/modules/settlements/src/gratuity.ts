import { and, asc, eq, inArray, sql } from '@solarhr/db/orm';
import { employmentDetails, gratuityAccruals, legalEntities } from '@solarhr/db';
import { ConflictError, ValidationError, type ScopedSession } from '@solarhr/core';
import { employmentFactsList } from '@solarhr/module-compensation';
import { wageHistory, type WageMonth } from '@solarhr/module-payroll-run';
import { computeGratuity, gratuityAccrual, gratuityLiability } from '@solarhr/payroll';
import { addDays, isBusinessDate } from '@solarhr/rules';
import { now as clockNow } from './clock';
import { AUDIT, COUNTRY, SEAL } from './constants';
import { delegated, orgToday, require_, sealJson, trustedSession, unsealJson } from './context';
import { settlementPermissions as p } from './permissions';
import { readSettlementPolicy, rulesBook } from './policy';
import { monthEnd } from './pure';
import { serviceStarts } from './service';

/*
 * Gratuity (STAT-06): who is eligible, their service and the liability on a date (the gratuity if
 * service ended that day, threshold waived), and the monthly provision per legal entity: the change
 * in the liability over the month, per person, stored sealed and posted to the payroll journal of
 * that month (payroll-outputs' journal extras). Paying gratuity happens in a final settlement.
 * The last drawn wage is the `gratuity_wage` base of the latest locked month.
 */

export interface GratuityRow {
  personId: string;
  name: string;
  employeeCode: string | null;
  legalEntityId: string | null;
  joiningDate: string;
  fixedTerm: boolean;
  completedYears: number;
  extraMonths: number;
  eligible: boolean;
  /** Paise as text; null when no locked month gives a wage yet. */
  lastWage: string | null;
  liability: string | null;
  ceilingReached: boolean;
}

async function latestWages(
  s: ScopedSession,
  personIds: string[],
  upTo: string,
): Promise<Map<string, WageMonth[]>> {
  const months = await wageHistory(delegated(s, ['payroll.result.read']), {
    personIds,
    from: addDays(upTo, -400),
    to: upTo,
  });
  const out = new Map<string, WageMonth[]>();
  for (const m of months) out.set(m.personId, [...(out.get(m.personId) ?? []), m]);
  for (const list of out.values()) list.sort((a, b) => (a.periodFrom < b.periodFrom ? -1 : 1));
  return out;
}

/** The wage in force at a month: that month's, else the latest earlier one. */
const wageAt = (list: WageMonth[] | undefined, month: string): bigint | null => {
  if (!list) return null;
  const earlier = list.filter((m) => m.periodFrom <= month);
  return earlier.length ? earlier[earlier.length - 1]!.gratuityWage : null;
};

/** Eligibility and liability on a date for everyone employed then whom the caller may see. */
export async function gratuityOverview(
  s: ScopedSession,
  input: { asOf?: string | undefined; legalEntityId?: string | undefined } = {},
  options: { now?: Date } = {},
): Promise<{
  asOf: string;
  rows: GratuityRow[];
  entities: { id: string; name: string }[];
  totals: { liability: string; eligible: number; people: number };
}> {
  require_(s, p['settlements.gratuity.read']);
  const asOf = input.asOf ?? (await orgToday(s, options.now));
  if (!isBusinessDate(asOf)) throw new ValidationError('errors.settlements.badDate');
  const facts = (
    await employmentFactsList(
      s,
      asOf,
      p['settlements.gratuity.read'],
      sql`e.start_date <= ${asOf}::date and (e.end_date is null or e.end_date >= ${asOf}::date)`,
    )
  )
    .filter((f) => !input.legalEntityId || f.legalEntityId === input.legalEntityId)
    // One row per person: the live employment (a person never counts twice).
    .filter((f, i, all) => all.findIndex((x) => x.personId === f.personId) === i);
  const ids = facts.map((f) => f.personId);
  const starts = await serviceStarts(s, ids);
  const wages = ids.length ? await latestWages(s, ids, asOf) : new Map();
  const types = ids.length
    ? await trustedSession(s)
        .tx.select({
          employmentId: employmentDetails.employmentId,
          type: employmentDetails.employmentType,
        })
        .from(employmentDetails)
        .where(
          inArray(
            employmentDetails.employmentId,
            facts.map((f) => f.employmentId),
          ),
        )
    : [];
  const fixed = new Set(types.filter((t) => t.type === 'fixed_term').map((t) => t.employmentId));
  const book = await rulesBook(s);
  const rows: GratuityRow[] = [];
  let total = 0n;
  let eligibleCount = 0;
  for (const f of facts) {
    const wage = wageAt(wages.get(f.personId), `${asOf.slice(0, 7)}-01`);
    const base = {
      scope: { country: COUNTRY },
      joiningDate: starts.get(f.personId) ?? f.startDate,
      lastWorkingDay: asOf,
      lastWage: wage ?? 0n,
      isFixedTerm: fixed.has(f.employmentId),
    };
    const actual = computeGratuity(book, { ...base, deathOrDisablement: false });
    const liability = wage === null ? null : gratuityLiability(book, base);
    if (liability) total += liability.amount;
    if (actual.eligible) eligibleCount += 1;
    rows.push({
      personId: f.personId,
      name: f.personName,
      employeeCode: f.employeeCode,
      legalEntityId: f.legalEntityId,
      joiningDate: starts.get(f.personId) ?? f.startDate,
      fixedTerm: fixed.has(f.employmentId),
      completedYears: actual.service.completedYears,
      extraMonths: actual.service.extraMonths,
      eligible: actual.eligible,
      lastWage: wage === null ? null : wage.toString(),
      liability: liability ? liability.amount.toString() : null,
      ceilingReached: liability?.ceilingReached ?? false,
    });
  }
  await s.audit({
    action: 'settlements.gratuity.viewed',
    entityType: AUDIT.gratuity,
    entityId: input.legalEntityId ?? 'all',
    metadata: { people: rows.length, asOf },
  });
  rows.sort((a, b) => a.name.localeCompare(b.name));
  const entityIds = [...new Set(rows.map((r) => r.legalEntityId).filter((x): x is string => !!x))];
  const entities = entityIds.length
    ? await s.tx
        .select({ id: legalEntities.id, name: legalEntities.legalName })
        .from(legalEntities)
        .where(and(eq(legalEntities.orgId, s.actor.orgId), inArray(legalEntities.id, entityIds)))
        .orderBy(asc(legalEntities.legalName))
    : [];
  return {
    asOf,
    rows,
    entities,
    totals: { liability: total.toString(), eligible: eligibleCount, people: rows.length },
  };
}

interface AccrualFigures {
  people: {
    personId: string;
    opening: bigint;
    closing: bigint;
    accrual: bigint;
    eligible: boolean;
  }[];
  opening: bigint;
  closing: bigint;
  accrual: bigint;
}

/** Computes (or recomputes) the gratuity provision of a legal entity for a month. */
export async function computeAccrual(
  s: ScopedSession,
  input: { legalEntityId: string; month: string },
  options: { now?: Date } = {},
): Promise<{ month: string; people: number; accrual: string; closing: string }> {
  require_(s, p['settlements.gratuity.accrue']);
  if (!/^\d{4}-\d{2}-01$/.test(input.month))
    throw new ValidationError('errors.settlements.badDate');
  const today = await orgToday(s, options.now);
  if (input.month > today) throw new ValidationError('errors.settlements.inFuture');
  const end = monthEnd(input.month);
  const prevEnd = addDays(input.month, -1);
  const facts = (
    await employmentFactsList(
      delegated(s, ['compensation.payroll_input.read']),
      end,
      'compensation.payroll_input.read',
      sql`e.start_date <= ${end}::date and (e.end_date is null or e.end_date >= ${end}::date)`,
    )
  )
    .filter((f) => f.legalEntityId === input.legalEntityId)
    .filter((f, i, all) => all.findIndex((x) => x.personId === f.personId) === i);
  const ids = facts.map((f) => f.personId);
  const starts = await serviceStarts(s, ids);
  const wages = ids.length ? await latestWages(s, ids, end) : new Map();
  const types = ids.length
    ? await trustedSession(s)
        .tx.select({
          employmentId: employmentDetails.employmentId,
          type: employmentDetails.employmentType,
        })
        .from(employmentDetails)
        .where(
          inArray(
            employmentDetails.employmentId,
            facts.map((f) => f.employmentId),
          ),
        )
    : [];
  const fixed = new Set(types.filter((t) => t.type === 'fixed_term').map((t) => t.employmentId));
  const book = await rulesBook(s);
  const policy = readSettlementPolicy(book, end);
  const figures: AccrualFigures = { people: [], opening: 0n, closing: 0n, accrual: 0n };
  const versionIds = new Set<string>(policy.versionIds);
  for (const f of facts) {
    const list = wages.get(f.personId);
    const wage = wageAt(list, input.month);
    if (wage === null) continue;
    const previous = wageAt(list, `${prevEnd.slice(0, 7)}-01`) ?? wage;
    const a = gratuityAccrual(book, {
      scope: { country: COUNTRY },
      joiningDate: starts.get(f.personId) ?? f.startDate,
      isFixedTerm: fixed.has(f.employmentId),
      monthEnd: end,
      previousMonthEnd: prevEnd,
      wage,
      previousWage: previous,
      accrueBeforeEligibility: policy.accrueBeforeEligibility,
      provisionFormula: policy.provisionFormula,
    });
    a.versionIds.forEach((v) => versionIds.add(v));
    figures.people.push({
      personId: f.personId,
      opening: a.opening,
      closing: a.closing,
      accrual: a.accrual,
      eligible: a.eligible,
    });
    figures.opening += a.opening;
    figures.closing += a.closing;
    figures.accrual += a.accrual;
  }
  const t = trustedSession(s);
  const values = {
    orgId: s.actor.orgId,
    legalEntityId: input.legalEntityId,
    month: input.month,
    personCount: figures.people.length,
    figuresEnc: await sealJson(s, SEAL.accrual, figures),
    versionIds: [...versionIds].sort(),
    computedAt: options.now ?? clockNow(),
    computedBy: s.actor.userId,
  };
  const [row] = await t.tx
    .insert(gratuityAccruals)
    .values(values)
    .onConflictDoUpdate({
      target: [gratuityAccruals.orgId, gratuityAccruals.legalEntityId, gratuityAccruals.month],
      set: {
        personCount: values.personCount,
        figuresEnc: values.figuresEnc,
        versionIds: values.versionIds,
        computedAt: values.computedAt,
        computedBy: values.computedBy,
      },
    })
    .returning();
  await s.audit({
    action: 'settlements.gratuity.accrued',
    entityType: AUDIT.gratuity,
    entityId: row!.id,
    metadata: { month: input.month, people: figures.people.length },
  });
  return {
    month: input.month,
    people: figures.people.length,
    accrual: figures.accrual.toString(),
    closing: figures.closing.toString(),
  };
}

/** The stored provisions the caller may see, newest month first. */
export async function listAccruals(s: ScopedSession): Promise<
  {
    id: string;
    legalEntityId: string;
    entityName: string;
    month: string;
    people: number;
    accrual: string;
    closing: string;
    computedAt: string;
  }[]
> {
  require_(s, p['settlements.gratuity.read']);
  const rows = await s.tx
    .select({ row: gratuityAccruals, name: legalEntities.legalName })
    .from(gratuityAccruals)
    .innerJoin(legalEntities, eq(legalEntities.id, gratuityAccruals.legalEntityId))
    .where(eq(gratuityAccruals.orgId, s.actor.orgId))
    .orderBy(sql`${gratuityAccruals.month} desc`, asc(legalEntities.legalName))
    .limit(60);
  const out = [];
  for (const { row, name } of rows) {
    const f = await unsealJson<AccrualFigures>(s, SEAL.accrual, row.figuresEnc);
    out.push({
      id: row.id,
      legalEntityId: row.legalEntityId,
      entityName: name,
      month: row.month,
      people: row.personCount,
      accrual: f.accrual.toString(),
      closing: f.closing.toString(),
      computedAt: row.computedAt.toISOString(),
    });
  }
  return out;
}

/** The month's provision total for the payroll journal (trusted read; the journal checks its own rights). */
export async function accrualTotal(
  s: ScopedSession,
  input: { legalEntityId: string; month: string },
): Promise<bigint | null> {
  const t = trustedSession(s);
  const [row] = await t.tx
    .select()
    .from(gratuityAccruals)
    .where(
      and(
        eq(gratuityAccruals.orgId, s.actor.orgId),
        eq(gratuityAccruals.legalEntityId, input.legalEntityId),
        eq(gratuityAccruals.month, input.month),
      ),
    );
  if (!row) return null;
  const f = await unsealJson<AccrualFigures>(t, SEAL.accrual, row.figuresEnc);
  return f.accrual;
}

export { ConflictError };
