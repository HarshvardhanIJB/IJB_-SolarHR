import { and, desc, eq, inArray, sql } from '@solarhr/db/orm';
import {
  incentiveCycleInputs,
  incentiveCycles,
  incentiveLines,
  incentiveSchemes,
  incentiveStatements,
  legalEntities,
  people,
  type Database,
} from '@solarhr/db';
import { NotFoundError, systemActor, withScope, type ScopedSession } from '@solarhr/core';
import { requestDownload, type DocumentDeps } from '@solarhr/core/documents';
import {
  generateDocument,
  getPublishedVersion,
  parseFields,
  type MergeData,
  type PdfRenderer,
} from '@solarhr/core/templates';
import { personCondition } from '@solarhr/module-people';
import { AUDIT, STATEMENT_DOCUMENT_TYPE } from './constants';
import { orgToday, ownPerson, requirePermission, trustedSession } from './context';
import { STATEMENT_TEMPLATE, incentivePermissions as p } from './permissions';
import {
  describeTerms,
  fromJson,
  ruleText,
  rupeesText,
  stepText,
  type InputFact,
  type PersonFacts,
  type SchemeTerms,
  type Step,
} from './pure';

/*
 * The person's side: the statements of their own incentives, with the working behind each amount, and
 * a manager's view of their team. A statement shows the person's own inputs and, for a shared deal or
 * milestone, their own share only, never another person's figure.
 */

export interface MyStatementRow {
  cycleId: string;
  serial: string;
  schemeName: string;
  periodFrom: string;
  periodTo: string;
  status: 'approved' | 'paid';
  paidOn: string | null;
  netPaise: string;
  /** Payroll took it but holds the person's pay: not paid to them yet. */
  held: boolean;
  document: 'none' | 'queued' | 'ready';
}

const signed = (n: bigint, kind: string): bigint => (kind === 'clawback' ? -n : n);

/** The signed-in person's own statements, newest first. Needs `incentives.statement.own`. */
export async function myStatements(s: ScopedSession): Promise<MyStatementRow[]> {
  requirePermission(s, p['incentives.statement.own']);
  let me: string;
  try {
    me = (await ownPerson(s)).personId;
  } catch {
    return [];
  }
  const t = trustedSession(s);
  const rows = await t.tx
    .select({ line: incentiveLines, cycle: incentiveCycles, schemeName: incentiveSchemes.name })
    .from(incentiveLines)
    .innerJoin(incentiveCycles, eq(incentiveCycles.id, incentiveLines.cycleId))
    .innerJoin(incentiveSchemes, eq(incentiveSchemes.id, incentiveCycles.schemeId))
    .where(
      and(
        eq(incentiveLines.orgId, s.actor.orgId),
        eq(incentiveLines.personId, me),
        // A person a cycle pays nothing has no statement of it.
        sql`${incentiveLines.amountPaise} > 0`,
        inArray(incentiveCycles.status, ['approved', 'paid']),
      ),
    )
    .orderBy(desc(incentiveCycles.periodFrom));
  const docs = await t.tx
    .select({ cycleId: incentiveStatements.cycleId, status: incentiveStatements.status })
    .from(incentiveStatements)
    .where(and(eq(incentiveStatements.orgId, s.actor.orgId), eq(incentiveStatements.personId, me)));
  const docOf = new Map(docs.map((d) => [d.cycleId, d.status]));
  const out = new Map<string, MyStatementRow>();
  for (const { line, cycle, schemeName } of rows) {
    const had = out.get(cycle.id);
    const net = (had ? BigInt(had.netPaise) : 0n) + signed(line.amountPaise, line.kind);
    const doc = docOf.get(cycle.id);
    out.set(cycle.id, {
      cycleId: cycle.id,
      serial: cycle.serial,
      schemeName,
      periodFrom: cycle.periodFrom,
      periodTo: cycle.periodTo,
      status: cycle.status === 'paid' ? 'paid' : 'approved',
      paidOn: cycle.paidOn,
      netPaise: net.toString(),
      held: (had?.held ?? false) || line.held,
      document: doc === 'ready' ? 'ready' : doc ? 'queued' : 'none',
    });
  }
  return [...out.values()];
}

export interface StatementInput {
  kind: 'own' | 'team' | 'share';
  ref: string;
  occurredOn: string;
  measureKey: string;
  late: boolean;
  /** Thousandths; null for a shared deal or milestone (its value is not the person's). */
  valueMilli: string | null;
  shareBps: number | null;
  role: string | null;
}

/** One of the signed-in person's statements, with the working. Needs `incentives.statement.own`. */
export async function getMyStatement(s: ScopedSession, cycleId: string) {
  requirePermission(s, p['incentives.statement.own']);
  const me = (await ownPerson(s)).personId;
  const t = trustedSession(s);
  const [row] = await t.tx
    .select({ cycle: incentiveCycles, schemeName: incentiveSchemes.name })
    .from(incentiveCycles)
    .innerJoin(incentiveSchemes, eq(incentiveSchemes.id, incentiveCycles.schemeId))
    .where(and(eq(incentiveCycles.orgId, s.actor.orgId), eq(incentiveCycles.id, cycleId)));
  if (!row || !['approved', 'paid'].includes(row.cycle.status)) throw new NotFoundError();
  const lines = await t.tx
    .select()
    .from(incentiveLines)
    .where(
      and(
        eq(incentiveLines.orgId, s.actor.orgId),
        eq(incentiveLines.cycleId, cycleId),
        eq(incentiveLines.personId, me),
        sql`${incentiveLines.amountPaise} > 0`,
      ),
    )
    .orderBy(incentiveLines.kind);
  if (lines.length === 0) throw new NotFoundError();
  const snapshots = await t.tx
    .select({ snapshot: incentiveCycleInputs.snapshot })
    .from(incentiveCycleInputs)
    .where(eq(incentiveCycleInputs.cycleId, cycleId));
  const mine = lines.find((l) => l.kind === 'earning' && l.facts);
  const team = mine ? fromJson<PersonFacts>(mine.facts).team : null;
  const inputs: StatementInput[] = [];
  for (const f of snapshots.map((x) => fromJson<InputFact>(x.snapshot))) {
    const share = f.shares.find((x) => x.personId === me);
    if (f.personId === me)
      inputs.push({
        kind: 'own',
        ref: f.ref,
        occurredOn: f.occurredOn,
        measureKey: f.measureKey,
        late: f.late,
        valueMilli: f.valueMilli.toString(),
        shareBps: null,
        role: null,
      });
    else if (share)
      inputs.push({
        kind: 'share',
        ref: f.ref,
        occurredOn: f.occurredOn,
        measureKey: f.measureKey,
        late: f.late,
        valueMilli: null,
        shareBps: share.bps ?? null,
        role: share.role ?? null,
      });
    else if (f.personId === null && f.team !== null && f.team === team)
      inputs.push({
        kind: 'team',
        ref: f.ref,
        occurredOn: f.occurredOn,
        measureKey: f.measureKey,
        late: f.late,
        valueMilli: f.valueMilli.toString(),
        shareBps: null,
        role: null,
      });
  }
  const terms = row.cycle.terms ? fromJson<SchemeTerms>(row.cycle.terms) : null;
  const [doc] = await t.tx
    .select({ status: incentiveStatements.status })
    .from(incentiveStatements)
    .where(and(eq(incentiveStatements.cycleId, cycleId), eq(incentiveStatements.personId, me)));
  await s.audit({
    action: 'incentives.statement.read',
    entityType: AUDIT.statement,
    entityId: cycleId,
  });
  return {
    cycleId,
    serial: row.cycle.serial,
    schemeName: row.schemeName,
    periodFrom: row.cycle.periodFrom,
    periodTo: row.cycle.periodTo,
    status: row.cycle.status === 'paid' ? ('paid' as const) : ('approved' as const),
    paidOn: row.cycle.paidOn,
    rule: terms ? describeTerms(terms) : [],
    versionIds: row.cycle.versionIds,
    inputs,
    lines: lines.map((l) => ({
      kind: l.kind,
      amountPaise: l.amountPaise.toString(),
      steps: l.steps as Step[],
    })),
    netPaise: lines.reduce((n, l) => n + signed(l.amountPaise, l.kind), 0n).toString(),
    held: lines.some((l) => l.held),
    document:
      doc?.status === 'ready' ? ('ready' as const) : doc ? ('queued' as const) : ('none' as const),
  };
}

/** A short-lived link to the statement document. Needs `incentives.statement.own`. */
export async function statementLink(
  s: ScopedSession,
  cycleId: string,
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  requirePermission(s, p['incentives.statement.own']);
  const me = (await ownPerson(s)).personId;
  const [row] = await trustedSession(s)
    .tx.select({ documentId: incentiveStatements.documentId })
    .from(incentiveStatements)
    .where(
      and(
        eq(incentiveStatements.orgId, s.actor.orgId),
        eq(incentiveStatements.cycleId, cycleId),
        eq(incentiveStatements.personId, me),
        eq(incentiveStatements.status, 'ready'),
      ),
    );
  if (!row?.documentId) throw new NotFoundError();
  const link = await requestDownload(s, row.documentId, {}, deps);
  return { url: link.url, fileName: link.fileName };
}

export interface TeamRow {
  personId: string;
  name: string;
  cycleId: string;
  serial: string;
  schemeName: string;
  periodFrom: string;
  periodTo: string;
  status: 'approved' | 'paid';
  netPaise: string;
}

/** What the people of the caller's team have been approved or paid. Needs `incentives.team.read`. */
export async function teamIncentives(s: ScopedSession): Promise<TeamRow[]> {
  requirePermission(s, p['incentives.team.read']);
  const condition = await personCondition(s, p['incentives.team.read']);
  const rows = await trustedSession(s)
    .tx.select({
      personId: people.id,
      name: people.fullName,
      cycleId: incentiveCycles.id,
      serial: incentiveCycles.serial,
      schemeName: incentiveSchemes.name,
      periodFrom: incentiveCycles.periodFrom,
      periodTo: incentiveCycles.periodTo,
      status: incentiveCycles.status,
      net: sql<string>`coalesce(sum(case when ${incentiveLines.kind} = 'clawback' then -${incentiveLines.amountPaise} else ${incentiveLines.amountPaise} end), 0)::text`,
    })
    .from(incentiveLines)
    .innerJoin(people, eq(people.id, incentiveLines.personId))
    .innerJoin(incentiveCycles, eq(incentiveCycles.id, incentiveLines.cycleId))
    .innerJoin(incentiveSchemes, eq(incentiveSchemes.id, incentiveCycles.schemeId))
    .where(
      and(
        eq(incentiveLines.orgId, s.actor.orgId),
        condition,
        inArray(incentiveCycles.status, ['approved', 'paid']),
      ),
    )
    .groupBy(
      people.id,
      people.fullName,
      incentiveCycles.id,
      incentiveCycles.serial,
      incentiveSchemes.name,
      incentiveCycles.periodFrom,
      incentiveCycles.periodTo,
      incentiveCycles.status,
    )
    .orderBy(desc(incentiveCycles.periodFrom), people.fullName)
    .limit(500);
  return rows.map((r) => ({
    personId: r.personId,
    name: r.name,
    cycleId: r.cycleId,
    serial: r.serial,
    schemeName: r.schemeName,
    periodFrom: r.periodFrom,
    periodTo: r.periodTo,
    status: r.status === 'paid' ? 'paid' : 'approved',
    netPaise: r.net,
  }));
}

// ---------------------------------------------------------------------------------- the document

export interface StatementDeps extends DocumentDeps {
  renderer: PdfRenderer;
}

/** Makes the documents of paid cycles' statements from the published template (the worker calls this). */
export async function runStatements(
  db: Database,
  deps: StatementDeps,
): Promise<{ ready: number; waiting: number; failed: number }> {
  const result = { ready: 0, waiting: 0, failed: 0 };
  const pending = await db
    .select({ id: incentiveStatements.id, orgId: incentiveStatements.orgId })
    .from(incentiveStatements)
    .where(inArray(incentiveStatements.status, ['queued', 'waiting_for_template']))
    .limit(50);
  for (const { id, orgId } of pending) {
    try {
      const outcome = await withScope(db, systemActor(orgId), async (s) => {
        const [row] = await s.tx
          .select()
          .from(incentiveStatements)
          .where(eq(incentiveStatements.id, id))
          .for('update', { skipLocked: true });
        if (!row || row.documentId) return 'skipped' as const;
        const published = await getPublishedVersion(s, STATEMENT_TEMPLATE).then(
          (v) => v,
          () => null,
        );
        if (!published) {
          if (row.status !== 'waiting_for_template')
            await s.tx
              .update(incentiveStatements)
              .set({ status: 'waiting_for_template' })
              .where(eq(incentiveStatements.id, id));
          return 'waiting' as const;
        }
        const [person] = await s.tx.select().from(people).where(eq(people.id, row.personId));
        const [cycle] = await s.tx
          .select()
          .from(incentiveCycles)
          .where(eq(incentiveCycles.id, row.cycleId));
        const [scheme] = cycle
          ? await s.tx
              .select()
              .from(incentiveSchemes)
              .where(eq(incentiveSchemes.id, cycle.schemeId))
          : [];
        if (!person || !cycle || !scheme || !cycle.terms) throw new NotFoundError();
        const lines = await s.tx
          .select()
          .from(incentiveLines)
          .where(and(eq(incentiveLines.cycleId, cycle.id), eq(incentiveLines.personId, person.id)));
        const mine = lines.find((l) => l.kind === 'earning' && l.facts);
        const code = mine ? fromJson<PersonFacts>(mine.facts).employeeCode : '';
        const net = lines.reduce((n, l) => n + signed(l.amountPaise, l.kind), 0n);
        const working = lines
          .flatMap((l) => (l.steps as Step[]).filter((x) => x.code !== 'result').map(stepText))
          .join(' ');
        // The letterhead is the legal entity the person was paid by (the one of their line), else the first.
        const [first] = await s.tx
          .select({ id: legalEntities.id })
          .from(legalEntities)
          .where(eq(legalEntities.orgId, orgId))
          .orderBy(legalEntities.code)
          .limit(1);
        const entityId = lines.find((l) => l.legalEntityId !== null)?.legalEntityId ?? first!.id;
        const today = await orgToday(s.tx, orgId);
        const data: MergeData = {
          employeeName: person.fullName,
          employeeCode: code || '—',
          schemeName: scheme.name,
          serial: cycle.serial,
          period: `${cycle.periodFrom} to ${cycle.periodTo}`,
          rule: ruleText(describeTerms(fromJson<SchemeTerms>(cycle.terms))).join(' '),
          working,
          amount: rupeesText(net),
          paidOn: cycle.paidOn ?? '—',
        };
        const known = new Set(parseFields(published.version.fields).map((f) => f.key));
        for (const key of Object.keys(data)) if (!known.has(key)) delete data[key];
        const generated = await generateDocument(
          s,
          {
            templateKey: STATEMENT_TEMPLATE,
            data,
            legalEntityId: entityId,
            ownerEntityType: 'people.person',
            ownerEntityId: person.id,
            ...(person.userId ? { subjectUserId: person.userId } : {}),
            title: `Incentive statement ${cycle.serial}`,
            documentTypeKey: STATEMENT_DOCUMENT_TYPE,
            issueDate: today,
          },
          deps,
        );
        await s.tx
          .update(incentiveStatements)
          .set({ status: 'ready', documentId: generated.documentId, madeAt: new Date() })
          .where(eq(incentiveStatements.id, id));
        await s.audit({
          action: 'incentives.statement.make',
          entityType: AUDIT.statement,
          entityId: cycle.id,
          metadata: { statementId: id, documentId: generated.documentId },
        });
        return 'ready' as const;
      });
      if (outcome === 'ready') result.ready += 1;
      if (outcome === 'waiting') result.waiting += 1;
    } catch (error) {
      result.failed += 1;
      console.warn(`[incentives] statement failed: ${(error as Error).name}`);
    }
  }
  return result;
}
