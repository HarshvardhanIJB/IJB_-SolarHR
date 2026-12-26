import { and, asc, desc, eq, inArray, sql } from '@solarhr/db/orm';
import {
  approvalAssignments,
  legalEntities,
  openingPayBatches,
  openingPayRecords,
  openingPaySettings,
  type OpeningPayIssue,
} from '@solarhr/db';
import {
  NotFoundError,
  ValidationError,
  hasPermission,
  loadActor,
  type ScopedSession,
} from '@solarhr/core';
import {
  entitySpans,
  openingStandings,
  type EntitySpan,
  type OpeningMonth,
} from '@solarhr/module-payroll-run';
import type { BatchStatus, OpeningState } from './client';
import { BATCH_AUDIT, RECORD_AUDIT } from './constants';
import {
  currentYear,
  peopleInScope,
  requireFigures,
  requirePermission,
  userNames,
} from './context';
import { unsealMonths } from './data';
import { loadBatch, type BatchRow } from './imports';
import { REVEAL, openingPayPermissions as p } from './permissions';
import { quarterSums, storedReturns } from './returns';
import { toJson } from '@solarhr/payroll';
import { differs, salaryOnRecord } from './salary';

/*
 * What payroll reads: who is accounted for and who is missing, an import for its approver (with the
 * totals to hold against the returns filed and each figure against the salary on record), and one
 * person's versions. Amounts travel as strings of paise; reading them is audited, without them.
 */

export interface PersonRow {
  personId: string;
  name: string;
  employeeCode: string | null;
  state: OpeningState;
  missing: string[];
  /** Months counted as nothing paid because a locked run left them out: to be confirmed. */
  confirm: string[];
  months: string[];
  version: number | null;
  /** The signed-in user themselves: another payroll user prepares their figures. */
  self: boolean;
}

export interface Overview {
  taxYear: string | null;
  /** Figures cover the months before this one (the current month). */
  month: string;
  people: PersonRow[];
  counts: Record<OpeningState, number>;
  imports: BatchView[];
  canPrepare: boolean;
  tolerance: { percent: number; floorPaise: string };
  canSetTolerance: boolean;
}

export interface BatchView {
  id: string;
  kind: BatchRow['kind'];
  status: BatchStatus;
  taxYear: string;
  fileName: string | null;
  rowCount: number;
  peopleCount: number;
  issues: OpeningPayIssue[];
  note: string | null;
  preparedBy: string | null;
  approvedBy: string | null;
  createdAt: string;
  approvalRequestId: string | null;
  mine: boolean;
}

async function batchViews(s: ScopedSession, rows: readonly BatchRow[]): Promise<BatchView[]> {
  const names = await userNames(
    s,
    rows.flatMap((r) => [r.createdBy, r.approvedBy]),
  );
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    status: r.status,
    taxYear: r.taxYear,
    fileName: r.fileName,
    rowCount: r.rowCount,
    peopleCount: r.peopleCount,
    issues: r.issues,
    note: r.note,
    preparedBy: r.createdBy ? (names.get(r.createdBy) ?? null) : null,
    approvedBy: r.approvedBy ? (names.get(r.approvedBy) ?? null) : null,
    createdAt: r.createdAt.toISOString(),
    approvalRequestId: r.approvalRequestId,
    mine: r.createdBy === s.actor.userId,
  }));
}

export async function toleranceOf(
  s: ScopedSession,
): Promise<{ percent: number; floorPaise: bigint }> {
  const [row] = await s.tx
    .select()
    .from(openingPaySettings)
    .where(eq(openingPaySettings.orgId, s.actor.orgId));
  return {
    percent: row?.tolerancePercent ?? 5,
    floorPaise: row?.toleranceFloorPaise ?? 10_000n,
  };
}

/** The tolerance beyond which a figure is pointed out to the approver. */
export async function saveTolerance(s: ScopedSession, input: { percent: number }): Promise<void> {
  requireFigures(s, p['opening_pay.figures.approve']);
  if (!Number.isInteger(input.percent) || input.percent < 0 || input.percent > 100)
    throw new ValidationError('errors.openingPay.badTolerance');
  const before = await toleranceOf(s);
  await s.tx
    .insert(openingPaySettings)
    .values({
      orgId: s.actor.orgId,
      tolerancePercent: input.percent,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .onConflictDoUpdate({
      target: openingPaySettings.orgId,
      set: { tolerancePercent: input.percent, updatedBy: s.actor.userId },
    });
  await s.audit({
    action: 'opening_pay.tolerance',
    entityType: BATCH_AUDIT,
    entityId: s.actor.orgId,
    before: { percent: before.percent },
    after: { percent: input.percent },
  });
}

/** Everyone in scope who worked here in an earlier month of the tax year, and where they stand. */
export async function overview(s: ScopedSession): Promise<Overview> {
  requirePermission(s, p['opening_pay.figures.read']);
  const year = await currentYear(s);
  const tolerance = await toleranceOf(s);
  const imports = await s.tx
    .select()
    .from(openingPayBatches)
    .where(eq(openingPayBatches.orgId, s.actor.orgId))
    .orderBy(desc(openingPayBatches.createdAt))
    .limit(50);
  const base = {
    taxYear: year.taxYear?.label ?? null,
    month: year.runMonth,
    imports: await batchViews(s, imports),
    canPrepare:
      hasPermission(s.actor, p['opening_pay.figures.prepare']) && hasPermission(s.actor, REVEAL),
    tolerance: { percent: tolerance.percent, floorPaise: String(tolerance.floorPaise) },
    canSetTolerance:
      hasPermission(s.actor, p['opening_pay.figures.approve']) && hasPermission(s.actor, REVEAL),
  };
  const counts = {
    missing: 0,
    gap: 0,
    confirm: 0,
    waiting: 0,
    approved: 0,
    no_earlier_pay: 0,
    not_needed: 0,
  } satisfies Record<OpeningState, number>;
  if (!year.taxYear) return { ...base, people: [], counts };

  const reach = await peopleInScope(s, p['opening_pay.figures.read']);
  const ids = [...reach.keys()];
  const standings = await openingStandings(s, {
    personIds: ids,
    taxYear: year.taxYear,
    runMonth: year.runMonth,
  });
  const records = ids.length
    ? await s.tx
        .select({
          personId: openingPayRecords.personId,
          kind: openingPayRecords.kind,
          status: openingPayRecords.status,
          versionNo: openingPayRecords.versionNo,
          months: openingPayRecords.months,
        })
        .from(openingPayRecords)
        .where(
          and(
            eq(openingPayRecords.orgId, s.actor.orgId),
            eq(openingPayRecords.taxYear, year.taxYear.label),
            inArray(openingPayRecords.personId, ids),
          ),
        )
        .orderBy(asc(openingPayRecords.versionNo))
    : [];
  const spans = await entitySpans(s, ids);
  const people: PersonRow[] = [];
  for (const person of reach.values()) {
    const standing = standings.get(person.personId);
    const mine = records.filter((r) => r.personId === person.personId);
    const approved = mine.filter((r) => r.status === 'approved');
    const latest = approved.at(-1);
    const employedEarlier = employedBefore(
      spans.get(person.personId) ?? [],
      year.taxYear.start,
      year.runMonth,
    );
    if (!employedEarlier && mine.length === 0) continue;
    const state: OpeningState = mine.some((r) => r.status === 'pending')
      ? 'waiting'
      : standing?.standing.state === 'missing'
        ? 'missing'
        : standing?.standing.state === 'gap'
          ? 'gap'
          : standing?.standing.confirm
            ? 'confirm'
            : latest
              ? latest.kind === 'figures'
                ? 'approved'
                : 'no_earlier_pay'
              : 'not_needed';
    counts[state] += 1;
    people.push({
      personId: person.personId,
      name: person.fullName,
      employeeCode: person.employeeCode,
      state,
      missing: standing?.standing.missing ?? [],
      confirm: standing?.standing.confirm ?? [],
      months: [...new Set((standing?.covers ?? []).flatMap((c) => [...c.months]))].sort(),
      version: latest?.versionNo ?? null,
      self: person.userId === s.actor.userId,
    });
  }
  const order: OpeningState[] = [
    'missing',
    'gap',
    'confirm',
    'waiting',
    'approved',
    'no_earlier_pay',
    'not_needed',
  ];
  people.sort(
    (a, b) => order.indexOf(a.state) - order.indexOf(b.state) || a.name.localeCompare(b.name),
  );
  return { ...base, people, counts };
}

function employedBefore(
  spans: readonly EntitySpan[],
  taxYearStart: string,
  month: string,
): boolean {
  return spans.some((x) => x.from < `${month}-01` && (x.to === null || x.to >= taxYearStart));
}

export interface MonthFigures {
  month: string;
  taxable: string;
  tds: string;
  professionalTax: string;
  basic: string;
  hra: string;
  gross: string;
  /** Taxable pay of a whole month on the salary on record; null where none is on record. */
  onRecord: string | null;
  flagged: boolean;
}

export interface ReviewPerson {
  personId: string;
  name: string;
  employeeCode: string | null;
  entityName: string;
  regime: 'new' | 'old' | null;
  months: MonthFigures[];
  taxable: string;
  tds: string;
  professionalTax: string;
  flagged: number;
  /** Month by month against the version this one replaces; null for a first version. */
  changes: MonthChange[] | null;
}

export interface MonthAmounts {
  taxable: string;
  tds: string;
  professionalTax: string;
  gross: string;
}

export interface MonthChange {
  month: string;
  before: MonthAmounts | null;
  after: MonthAmounts | null;
  /** True where anything in the month differs, shown or not (salary, rent allowance, regime). */
  changed: boolean;
  /** Why the month was taken out. */
  reason: string | null;
}

export interface QuarterTotal {
  legalEntityId: string;
  entityName: string;
  /** 1 to 4, from the start of the tax year. */
  quarter: number;
  taxable: string;
  tds: string;
  /** With the figures already approved for others (what the returns filed should show). */
  allTaxable: string;
  allTds: string;
  /** The figures typed from the return filed, if any. */
  returnTaxable: string | null;
  returnTds: string | null;
}

export interface BatchReview {
  batch: BatchView;
  statements: { personId: string; name: string; entityName: string }[];
  people: ReviewPerson[];
  quarters: QuarterTotal[];
  totals: { taxable: string; tds: string; flagged: number };
  /** True for the person who may type the returns' figures: the second one, while it waits. */
  canEnterReturns: boolean;
  tolerancePercent: number;
  /** While it waits: whom it went to when nobody of payroll could take it. */
  fallback: {
    approvers: string[];
    /** None of them may see salary, so figures cannot be approved by any of them. */
    blocked: boolean;
  } | null;
}

async function fallbackOf(s: ScopedSession, batch: BatchRow): Promise<BatchReview['fallback']> {
  if (batch.status !== 'awaiting_approval' || !batch.approvalRequestId) return null;
  const waiting = await s.tx
    .select({ userId: approvalAssignments.approverId, source: approvalAssignments.source })
    .from(approvalAssignments)
    .where(
      and(
        eq(approvalAssignments.orgId, s.actor.orgId),
        eq(approvalAssignments.requestId, batch.approvalRequestId),
        eq(approvalAssignments.status, 'pending'),
      ),
    );
  if (waiting.length === 0 || waiting.some((a) => a.source !== 'fallback')) return null;
  const names = await userNames(
    s,
    waiting.map((a) => a.userId),
  );
  let sees = false;
  for (const a of waiting)
    sees ||= hasPermission(
      await loadActor(s.tx, { orgId: s.actor.orgId, userId: a.userId }),
      REVEAL,
    );
  return {
    approvers: waiting.map((a) => names.get(a.userId) ?? '').filter(Boolean),
    blocked: batch.kind === 'figures' && !sees,
  };
}

async function entityNames(s: ScopedSession): Promise<Map<string, string>> {
  const rows = await s.tx
    .select({ id: legalEntities.id, name: legalEntities.legalName })
    .from(legalEntities)
    .where(eq(legalEntities.orgId, s.actor.orgId));
  return new Map(rows.map((r) => [r.id, r.name]));
}

async function monthFigures(
  s: ScopedSession,
  person: { personId: string; legalEntityId: string },
  months: readonly OpeningMonth[],
  tolerance: { percent: number; floorPaise: bigint },
): Promise<MonthFigures[]> {
  const record = await salaryOnRecord(s, { ...person, months: months.map((m) => m.month) });
  return months.map((m) => {
    const onRecord = record.get(m.month)?.taxable ?? null;
    return {
      month: m.month,
      taxable: String(m.taxableSalary),
      tds: String(m.tds),
      professionalTax: String(m.professionalTax),
      basic: String(m.basicSalary),
      hra: String(m.hraReceived),
      gross: String(m.gross),
      onRecord: onRecord === null ? null : String(onRecord),
      flagged: onRecord === null || differs(m.taxableSalary, onRecord, tolerance),
    };
  });
}

const amountsOf = (m: OpeningMonth | undefined): MonthAmounts | null =>
  m
    ? {
        taxable: String(m.taxableSalary),
        tds: String(m.tds),
        professionalTax: String(m.professionalTax),
        gross: String(m.gross),
      }
    : null;

function monthChanges(
  before: readonly OpeningMonth[],
  after: readonly OpeningMonth[],
  removals: readonly { month: string; reason: string }[],
): MonthChange[] {
  const months = [...new Set([...before, ...after].map((m) => m.month))].sort();
  return months.map((month) => {
    const had = before.find((m) => m.month === month);
    const has = after.find((m) => m.month === month);
    return {
      month,
      before: amountsOf(had),
      after: amountsOf(has),
      changed: !had || !has || toJson(had) !== toJson(has),
      reason: removals.find((r) => r.month === month)?.reason ?? null,
    };
  });
}

const sum = <T>(list: readonly T[], of: (x: T) => bigint): bigint =>
  list.reduce((total, x) => total + of(x), 0n);

/** An import as its approver sees it: by quarter and legal entity, and person by person. */
export async function reviewBatch(s: ScopedSession, id: string): Promise<BatchReview> {
  requirePermission(s, p['opening_pay.figures.read']);
  // A statement is names and months, open to whoever reads here; anything else shows amounts.
  const [found] = await s.tx
    .select({ kind: openingPayBatches.kind })
    .from(openingPayBatches)
    .where(and(eq(openingPayBatches.orgId, s.actor.orgId), eq(openingPayBatches.id, id)));
  if (found?.kind !== 'no_earlier_pay') requireFigures(s, p['opening_pay.figures.read']);
  const batch = await loadBatch(s, id);
  const all = await s.tx
    .select()
    .from(openingPayRecords)
    .where(
      and(eq(openingPayRecords.orgId, s.actor.orgId), eq(openingPayRecords.taxYear, batch.taxYear)),
    )
    .orderBy(asc(openingPayRecords.versionNo));
  const reach = await peopleInScope(s, p['opening_pay.figures.read']);
  const mine = all.filter((r) => r.batchId === id && reach.has(r.personId));
  const names = await entityNames(s);
  const tolerance = await toleranceOf(s);

  const people: ReviewPerson[] = [];
  const statements: BatchReview['statements'] = [];
  const ordered = [...mine].sort((a, b) =>
    reach.get(a.personId)!.fullName.localeCompare(reach.get(b.personId)!.fullName),
  );
  for (const record of ordered) {
    const person = reach.get(record.personId)!;
    const entityName = names.get(record.legalEntityId) ?? '';
    if (record.kind !== 'figures' || !record.dataEnc) {
      statements.push({ personId: record.personId, name: person.fullName, entityName });
      continue;
    }
    const months = await unsealMonths(s, record.dataEnc);
    const figures = await monthFigures(s, record, months, tolerance);
    // The version it replaces: the latest approved one before it, of this person and entity.
    const replaced = all
      .filter(
        (r) =>
          r.status === 'approved' &&
          r.id !== record.id &&
          r.personId === record.personId &&
          r.legalEntityId === record.legalEntityId &&
          (record.versionNo === null || (r.versionNo ?? 0) < record.versionNo),
      )
      .at(-1);
    const before = replaced?.dataEnc ? await unsealMonths(s, replaced.dataEnc) : [];
    people.push({
      personId: record.personId,
      name: person.fullName,
      employeeCode: person.employeeCode,
      entityName,
      regime: months[0]?.regime ?? null,
      months: figures,
      taxable: String(sum(months, (m) => m.taxableSalary)),
      tds: String(sum(months, (m) => m.tds)),
      professionalTax: String(sum(months, (m) => m.professionalTax)),
      flagged: figures.filter((f) => f.flagged).length,
      changes: replaced ? monthChanges(before, months, record.removals) : null,
    });
  }
  // A statement opens no figure, its own or others'.
  const sums = batch.kind === 'figures' ? await quarterSums(s, batch) : [];
  const returns = batch.kind === 'figures' ? await storedReturns(s, batch) : [];
  if (batch.kind === 'figures')
    await s.audit({
      action: 'opening_pay.figures.view',
      entityType: BATCH_AUDIT,
      entityId: id,
      metadata: { people: people.length, amountsShown: true },
    });
  return {
    batch: (await batchViews(s, [batch]))[0]!,
    statements,
    people,
    quarters: sums
      .map((q) => {
        const typed = returns.find(
          (r) => r.legalEntityId === q.legalEntityId && r.quarter === q.quarter,
        );
        return {
          legalEntityId: q.legalEntityId,
          entityName: names.get(q.legalEntityId) ?? '',
          quarter: q.quarter,
          taxable: String(q.taxable),
          tds: String(q.tds),
          allTaxable: String(q.allTaxable),
          allTds: String(q.allTds),
          returnTaxable: typed?.returnTaxable == null ? null : String(typed.returnTaxable),
          returnTds: typed?.returnTds == null ? null : String(typed.returnTds),
        };
      })
      .sort((a, b) => a.entityName.localeCompare(b.entityName) || a.quarter - b.quarter),
    canEnterReturns:
      batch.kind === 'figures' &&
      batch.status === 'awaiting_approval' &&
      batch.createdBy !== s.actor.userId &&
      hasPermission(s.actor, p['opening_pay.figures.approve']),
    totals: {
      taxable: String(sum(people, (x) => BigInt(x.taxable))),
      tds: String(sum(people, (x) => BigInt(x.tds))),
      flagged: people.reduce((n, x) => n + x.flagged, 0),
    },
    tolerancePercent: tolerance.percent,
    fallback: await fallbackOf(s, batch),
  };
}

export interface VersionView {
  id: string;
  batchId: string;
  kind: BatchRow['kind'];
  status: 'pending' | 'approved' | 'rejected';
  version: number | null;
  taxYear: string;
  entityName: string;
  preparedBy: string | null;
  approvedBy: string | null;
  createdAt: string;
  approvedAt: string | null;
  note: string | null;
  /** True for the version a pay run reads. */
  inForce: boolean;
  regime: 'new' | 'old' | null;
  months: MonthFigures[];
  taxable: string;
  tds: string;
}

export interface PersonRecord {
  personId: string;
  name: string;
  employeeCode: string | null;
  taxYear: string | null;
  state: OpeningState;
  missing: string[];
  confirm: string[];
  self: boolean;
  versions: VersionView[];
  canPrepare: boolean;
  tolerancePercent: number;
}

export async function personRecord(s: ScopedSession, personId: string): Promise<PersonRecord> {
  requireFigures(s, p['opening_pay.figures.read']);
  const person = (await peopleInScope(s, p['opening_pay.figures.read'], [personId])).get(personId);
  if (!person) throw new NotFoundError();
  const year = await currentYear(s);
  const rows = await s.tx
    .select({ r: openingPayRecords, b: openingPayBatches })
    .from(openingPayRecords)
    .innerJoin(openingPayBatches, eq(openingPayBatches.id, openingPayRecords.batchId))
    .where(
      and(eq(openingPayRecords.orgId, s.actor.orgId), eq(openingPayRecords.personId, personId)),
    )
    .orderBy(
      desc(openingPayRecords.createdAt),
      sql`${openingPayRecords.versionNo} desc nulls first`,
    );
  const names = await entityNames(s);
  const users = await userNames(
    s,
    rows.flatMap(({ r }) => [r.createdBy, r.approvedBy]),
  );
  const tolerance = await toleranceOf(s);
  const latest = new Map<string, number>();
  for (const { r } of rows)
    if (r.status === 'approved') {
      const key = `${r.legalEntityId}:${r.taxYear}`;
      latest.set(key, Math.max(latest.get(key) ?? 0, r.versionNo ?? 0));
    }
  const versions: VersionView[] = [];
  for (const { r, b } of rows) {
    const months = r.dataEnc ? await unsealMonths(s, r.dataEnc) : [];
    versions.push({
      id: r.id,
      batchId: r.batchId,
      kind: r.kind,
      status: r.status,
      version: r.versionNo,
      taxYear: r.taxYear,
      entityName: names.get(r.legalEntityId) ?? '',
      preparedBy: r.createdBy ? (users.get(r.createdBy) ?? null) : null,
      approvedBy: r.approvedBy ? (users.get(r.approvedBy) ?? null) : null,
      createdAt: r.createdAt.toISOString(),
      approvedAt: r.approvedAt?.toISOString() ?? null,
      note: b.note,
      inForce:
        r.status === 'approved' && latest.get(`${r.legalEntityId}:${r.taxYear}`) === r.versionNo,
      regime: months[0]?.regime ?? null,
      months: await monthFigures(s, r, months, tolerance),
      taxable: String(sum(months, (m) => m.taxableSalary)),
      tds: String(sum(months, (m) => m.tds)),
    });
  }
  const standing = year.taxYear
    ? (
        await openingStandings(s, {
          personIds: [personId],
          taxYear: year.taxYear,
          runMonth: year.runMonth,
        })
      ).get(personId)
    : undefined;
  const current = versions.filter((v) => v.taxYear === year.taxYear?.label);
  const inForce = current.find((v) => v.inForce);
  const state: OpeningState = current.some((v) => v.status === 'pending')
    ? 'waiting'
    : standing?.standing.state === 'missing'
      ? 'missing'
      : standing?.standing.state === 'gap'
        ? 'gap'
        : standing?.standing.confirm
          ? 'confirm'
          : inForce
            ? inForce.kind === 'figures'
              ? 'approved'
              : 'no_earlier_pay'
            : 'not_needed';
  if (versions.some((v) => v.months.length > 0))
    await s.audit({
      action: 'opening_pay.figures.view',
      entityType: RECORD_AUDIT,
      entityId: personId,
      metadata: { versions: versions.length, amountsShown: true },
    });
  return {
    personId,
    name: person.fullName,
    employeeCode: person.employeeCode,
    taxYear: year.taxYear?.label ?? null,
    state,
    missing: standing?.standing.missing ?? [],
    confirm: standing?.standing.confirm ?? [],
    self: person.userId === s.actor.userId,
    versions,
    canPrepare:
      hasPermission(s.actor, p['opening_pay.figures.prepare']) && person.userId !== s.actor.userId,
    tolerancePercent: tolerance.percent,
  };
}
