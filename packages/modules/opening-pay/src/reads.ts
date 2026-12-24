import { and, asc, desc, eq, inArray, sql } from '@solarhr/db/orm';
import {
  legalEntities,
  openingPayBatches,
  openingPayRecords,
  openingPaySettings,
  type OpeningPayIssue,
} from '@solarhr/db';
import { NotFoundError, ValidationError, hasPermission, type ScopedSession } from '@solarhr/core';
import {
  entitySpans,
  openingStandings,
  type EntitySpan,
  type OpeningMonth,
} from '@solarhr/module-payroll-run';
import type { BatchStatus, OpeningState } from './client';
import { BATCH_AUDIT, RECORD_AUDIT } from './constants';
import { currentYear, peopleInScope, requirePermission, userNames } from './context';
import { unsealMonths } from './data';
import { loadBatch, type BatchRow } from './imports';
import { openingPayPermissions as p } from './permissions';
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
  months: string[];
  version: number | null;
}

export interface Overview {
  taxYear: string | null;
  /** The current month: figures cover the months before it. */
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
  requirePermission(s, p['opening_pay.approve']);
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
  requirePermission(s, p['opening_pay.read']);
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
    month: year.month,
    imports: await batchViews(s, imports),
    canPrepare: hasPermission(s.actor, p['opening_pay.prepare']),
    tolerance: { percent: tolerance.percent, floorPaise: String(tolerance.floorPaise) },
    canSetTolerance: hasPermission(s.actor, p['opening_pay.approve']),
  };
  const counts = {
    missing: 0,
    gap: 0,
    waiting: 0,
    approved: 0,
    no_earlier_pay: 0,
    not_needed: 0,
  } satisfies Record<OpeningState, number>;
  if (!year.taxYear) return { ...base, people: [], counts };

  const reach = await peopleInScope(s, p['opening_pay.read']);
  const ids = [...reach.keys()];
  const standings = await openingStandings(s, {
    personIds: ids,
    taxYear: year.taxYear,
    runMonth: year.month,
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
      year.month,
    );
    if (!employedEarlier && mine.length === 0) continue;
    const state: OpeningState = mine.some((r) => r.status === 'pending')
      ? 'waiting'
      : standing?.standing.state === 'missing'
        ? 'missing'
        : standing?.standing.state === 'gap'
          ? 'gap'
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
      months: [...new Set((standing?.covers ?? []).flatMap((c) => [...c.months]))].sort(),
      version: latest?.versionNo ?? null,
    });
  }
  const order: OpeningState[] = [
    'missing',
    'gap',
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
}

export interface QuarterTotal {
  entityName: string;
  /** 1 to 4, from the start of the tax year. */
  quarter: number;
  taxable: string;
  tds: string;
  /** With the figures already approved for others (what the returns filed should show). */
  allTaxable: string;
  allTds: string;
}

export interface BatchReview {
  batch: BatchView;
  statements: { personId: string; name: string; entityName: string }[];
  people: ReviewPerson[];
  quarters: QuarterTotal[];
  totals: { taxable: string; tds: string; flagged: number };
  tolerancePercent: number;
}

async function entityNames(s: ScopedSession): Promise<Map<string, string>> {
  const rows = await s.tx
    .select({ id: legalEntities.id, name: legalEntities.legalName })
    .from(legalEntities)
    .where(eq(legalEntities.orgId, s.actor.orgId));
  return new Map(rows.map((r) => [r.id, r.name]));
}

const quarterOf = (taxYearStart: string, month: string): number => {
  const at = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7));
  return Math.floor((at(month) - at(taxYearStart)) / 3) + 1;
};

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

const sum = <T>(list: readonly T[], of: (x: T) => bigint): bigint =>
  list.reduce((total, x) => total + of(x), 0n);

/** An import as its approver sees it: by quarter and legal entity, and person by person. */
export async function reviewBatch(s: ScopedSession, id: string): Promise<BatchReview> {
  requirePermission(s, p['opening_pay.read']);
  const batch = await loadBatch(s, id);
  const all = await s.tx
    .select()
    .from(openingPayRecords)
    .where(
      and(eq(openingPayRecords.orgId, s.actor.orgId), eq(openingPayRecords.taxYear, batch.taxYear)),
    )
    .orderBy(asc(openingPayRecords.versionNo));
  const reach = await peopleInScope(s, p['opening_pay.read']);
  const mine = all.filter((r) => r.batchId === id && reach.has(r.personId));
  const names = await entityNames(s);
  const tolerance = await toleranceOf(s);

  const people: ReviewPerson[] = [];
  const statements: BatchReview['statements'] = [];
  // Quarter totals: this file's figures, and with everyone else's approved ones.
  const quarters = new Map<
    string,
    { entity: string; quarter: number; t: bigint; d: bigint; at: bigint; ad: bigint }
  >();
  const add = (entity: string, month: OpeningMonth, inFile: boolean) => {
    const quarter = quarterOf(batch.taxYearStart, month.month);
    const key = `${entity}:${quarter}`;
    const q = quarters.get(key) ?? { entity, quarter, t: 0n, d: 0n, at: 0n, ad: 0n };
    if (inFile) {
      q.t += month.taxableSalary;
      q.d += month.tds;
    }
    q.at += month.taxableSalary;
    q.ad += month.tds;
    quarters.set(key, q);
  };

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
    for (const month of months) add(record.legalEntityId, month, true);
    const figures = await monthFigures(s, record, months, tolerance);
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
    });
  }
  // The latest approved version of everyone not in this file.
  const inFile = new Set(mine.map((r) => `${r.personId}:${r.legalEntityId}`));
  const others = new Map<string, (typeof all)[number]>();
  for (const r of all)
    if (r.status === 'approved' && r.batchId !== id && reach.has(r.personId))
      others.set(`${r.personId}:${r.legalEntityId}`, r);
  for (const [key, record] of others) {
    if (inFile.has(key) || record.kind !== 'figures' || !record.dataEnc) continue;
    for (const month of await unsealMonths(s, record.dataEnc))
      add(record.legalEntityId, month, false);
  }

  await s.audit({
    action: 'opening_pay.figures.read',
    entityType: BATCH_AUDIT,
    entityId: id,
    metadata: { people: people.length, amountsShown: true },
  });
  return {
    batch: (await batchViews(s, [batch]))[0]!,
    statements,
    people,
    quarters: [...quarters.values()]
      .map((q) => ({
        entityName: names.get(q.entity) ?? '',
        quarter: q.quarter,
        taxable: String(q.t),
        tds: String(q.d),
        allTaxable: String(q.at),
        allTds: String(q.ad),
      }))
      .sort((a, b) => a.entityName.localeCompare(b.entityName) || a.quarter - b.quarter),
    totals: {
      taxable: String(sum(people, (x) => BigInt(x.taxable))),
      tds: String(sum(people, (x) => BigInt(x.tds))),
      flagged: people.reduce((n, x) => n + x.flagged, 0),
    },
    tolerancePercent: tolerance.percent,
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
  versions: VersionView[];
  canPrepare: boolean;
  tolerancePercent: number;
}

export async function personRecord(s: ScopedSession, personId: string): Promise<PersonRecord> {
  requirePermission(s, p['opening_pay.read']);
  const person = (await peopleInScope(s, p['opening_pay.read'], [personId])).get(personId);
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
          runMonth: year.month,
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
        : inForce
          ? inForce.kind === 'figures'
            ? 'approved'
            : 'no_earlier_pay'
          : 'not_needed';
  if (versions.some((v) => v.months.length > 0))
    await s.audit({
      action: 'opening_pay.figures.read',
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
    versions,
    canPrepare: hasPermission(s.actor, p['opening_pay.prepare']),
    tolerancePercent: tolerance.percent,
  };
}
