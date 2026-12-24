import { and, asc, eq, inArray, isNull } from '@solarhr/db/orm';
import { people, taxProofDecisions, taxProofs, taxRegimeReopens } from '@solarhr/db';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  assertNoSensitiveText,
  hasPermission,
  notify,
  type ScopedSession,
} from '@solarhr/core';
import { personCondition } from '@solarhr/module-people';
import { z } from 'zod';
import { AUDIT, EVENTS } from './constants';
import {
  lockDeclaration,
  orgDates,
  personLines,
  requireOther,
  requirePermission,
  today,
  type PersonLine,
} from './context';
import {
  inForceOf,
  itemViews,
  regimeStateOf,
  versionsOf,
  viewOf,
  type DataView,
  type ItemView,
  type Regime,
  type RegimeState,
} from './declarations';
import { itemsOf, latestDecisions, previousBasis, proofsOf, sealAmount, standing } from './items';
import { itemStatusOf, PREVIOUS_ITEM, type ItemKind } from './pure';
import { yearByLabel, yearsAround } from './windows';

/*
 * Payroll's side: the queue of proofs not looked at yet, one person's declaration, and the decision
 * on each item (accept up to the declared amount, or reject with a reason the employee reads).
 * Nobody decides on their own.
 */

export interface QueueRow {
  personId: string;
  fullName: string;
  employeeCode: string | null;
  /** Items with a proof nobody has looked at. */
  waiting: number;
  /** The organisation's date the oldest of those proofs arrived. */
  since: string;
}

export interface VerificationQueue {
  taxYear: string;
  years: string[];
  rows: QueueRow[];
  /** Regime reopenings waiting for a second person. */
  reopens: {
    id: string;
    personId: string;
    fullName: string;
    taxYear: string;
    reason: string;
  }[];
}

async function waitingReopens(s: ScopedSession): Promise<VerificationQueue['reopens']> {
  const condition = await personCondition(s, 'tax.declaration.verify');
  return s.tx
    .select({
      id: taxRegimeReopens.id,
      personId: taxRegimeReopens.personId,
      fullName: people.fullName,
      taxYear: taxRegimeReopens.taxYear,
      reason: taxRegimeReopens.reason,
    })
    .from(taxRegimeReopens)
    .innerJoin(people, eq(people.id, taxRegimeReopens.personId))
    .where(
      and(
        condition,
        eq(taxRegimeReopens.orgId, s.actor.orgId),
        eq(taxRegimeReopens.status, 'pending'),
      ),
    )
    .orderBy(asc(taxRegimeReopens.createdAt));
}

export async function verificationQueue(
  s: ScopedSession,
  input: { taxYear?: string | undefined } = {},
): Promise<VerificationQueue> {
  requirePermission(s, 'tax.declaration.verify');
  const on = await today(s);
  const years = await yearsAround(s, on);
  const rules = input.taxYear ? await yearByLabel(s, input.taxYear) : years[0];
  const reopens = await waitingReopens(s);
  if (!rules) return { taxYear: input.taxYear ?? '', years: [], rows: [], reopens };
  const condition = await personCondition(s, 'tax.declaration.verify');
  const candidates = await s.tx
    .selectDistinct({ personId: taxProofs.personId, userId: people.userId })
    .from(taxProofs)
    .innerJoin(people, eq(people.id, taxProofs.personId))
    .where(
      and(
        condition,
        eq(taxProofs.orgId, s.actor.orgId),
        eq(taxProofs.taxYear, rules.label),
        isNull(taxProofs.removedAt),
      ),
    );
  const ids = candidates.filter((c) => c.userId !== s.actor.userId).map((c) => c.personId);
  const proofs = await proofsOf(s, ids, rules.label);
  const decisions = await latestDecisions(s, ids, rules.label);
  const versions = await versionsOf(s, ids, rules.label);
  const lines = await personLines(s, ids);
  const dateOf = await orgDates(s);
  const rows: QueueRow[] = [];
  const oldest = new Map<string, number>();
  for (const id of ids) {
    const inForce = await inForceOf(s, id, rules, versions.get(id) ?? []);
    if (!inForce) continue;
    let waiting = 0;
    let since: Date | null = null;
    const stands = standing(inForce.data, decisions.get(id) ?? new Map());
    for (const item of itemsOf(inForce.data)) {
      const mine = proofs.get(id)?.get(item.key) ?? [];
      const decision = stands.get(item.key) ?? null;
      if (
        itemStatusOf(
          mine.map((p) => p.id),
          decision,
        ) !== 'pending'
      )
        continue;
      waiting += 1;
      for (const p of mine)
        if (!decision?.proofIds.includes(p.id) && (!since || p.uploadedAt < since))
          since = p.uploadedAt;
    }
    const line = lines.get(id);
    if (waiting === 0 || !line || !since) continue;
    rows.push({
      personId: id,
      fullName: line.fullName,
      employeeCode: line.employeeCode,
      waiting,
      since: dateOf(since),
    });
    oldest.set(id, since.getTime());
  }
  rows.sort((a, b) => oldest.get(a.personId)! - oldest.get(b.personId)!);
  return { taxYear: rules.label, years: years.map((y) => y.label), rows, reopens };
}

export interface DeclarationRecord {
  person: PersonLine;
  taxYear: string;
  regime: RegimeState;
  cities: string[];
  inForce: {
    versionNo: number;
    source: 'declaration' | 'onboarding';
    submittedOn: string | null;
    data: DataView;
  } | null;
  items: (ItemView & { kind: ItemKind })[];
  history: { versionNo: number; submittedOn: string; regime: Regime | null }[];
  reopen: { status: string; reason: string } | null;
  canVerify: boolean;
  canReopen: boolean;
}

export async function getDeclarationRecord(
  s: ScopedSession,
  input: { personId: string; taxYear?: string | undefined },
): Promise<DeclarationRecord> {
  const person = await requireOther(s, input.personId, 'tax.declaration.verify');
  const on = await today(s);
  const rules = input.taxYear ? await yearByLabel(s, input.taxYear) : (await yearsAround(s, on))[0];
  if (!rules) throw new NotFoundError();
  const rows = (await versionsOf(s, [person.personId], rules.label)).get(person.personId) ?? [];
  const inForce = await inForceOf(s, person.personId, rules, rows);
  const regime = await regimeStateOf(s, person.personId, rules, inForce, on);
  const [reopen] = await s.tx
    .select()
    .from(taxRegimeReopens)
    .where(
      and(
        eq(taxRegimeReopens.orgId, s.actor.orgId),
        eq(taxRegimeReopens.personId, person.personId),
        eq(taxRegimeReopens.taxYear, rules.label),
        inArray(taxRegimeReopens.status, ['pending', 'approved']),
      ),
    )
    .orderBy(asc(taxRegimeReopens.createdAt));
  const dateOf = await orgDates(s);
  await s.audit({
    action: 'reveal',
    entityType: AUDIT.declaration,
    entityId: inForce?.versionId ?? person.personId,
    metadata: { taxYear: rules.label, reason: 'Declaration opened by payroll' },
  });
  return {
    person,
    taxYear: rules.label,
    regime,
    cities: rules.cities,
    inForce: inForce
      ? {
          versionNo: inForce.versionNo,
          source: inForce.source,
          submittedOn: inForce.submittedAt ? dateOf(inForce.submittedAt) : null,
          data: viewOf(inForce.data),
        }
      : null,
    items: inForce ? await itemViews(s, person.personId, rules.label, inForce.data) : [],
    history: rows
      .filter((r) => r.status === 'submitted')
      .map((r) => ({
        versionNo: r.versionNo,
        submittedOn: dateOf(r.submittedAt!),
        regime: r.regime as Regime | null,
      }))
      .reverse(),
    reopen: reopen ? { status: reopen.status, reason: reopen.reason } : null,
    canVerify: true,
    canReopen: hasPermission(s.actor, 'tax.regime.reopen') && regime.locked && !reopen,
  };
}

const accepted = z
  .string()
  .regex(/^\d{1,12}$/, 'errors.tax.badAmount')
  .optional();

export const decisionInput = z.strictObject({
  personId: z.uuid(),
  taxYear: z.string().min(1).max(20),
  /** The version on the verifier's screen (0: the joining declaration). */
  versionNo: z.int().min(0),
  itemKey: z.string().min(1).max(80),
  outcome: z.enum(['accepted', 'rejected']),
  /** Accepted annual paise (rent: a month's; an earlier employer: tax), up to what is declared. */
  amount: accepted,
  /** An earlier employer only: its exemptions and professional tax, each up to what is declared. */
  exemptions: accepted,
  professionalTax: accepted,
  reason: z.string().trim().max(300).optional(),
  /** The proofs the verifier was looking at. */
  proofIds: z.array(z.uuid()).min(1).max(100),
});

export async function decideProof(
  s: ScopedSession,
  input: z.input<typeof decisionInput>,
): Promise<void> {
  const value = decisionInput.parse(input);
  const person = await requireOther(s, value.personId, 'tax.declaration.verify');
  const rules = await yearByLabel(s, value.taxYear);
  if (!rules) throw new ValidationError('errors.tax.unknownYear');
  // No submission of this declaration comes between reading it and recording the decision.
  await lockDeclaration(s, person.personId, rules.label);
  const inForce = await inForceOf(s, person.personId, rules);
  if (inForce && inForce.versionNo !== value.versionNo)
    throw new ConflictError('errors.tax.newerVersion');
  const item = inForce ? itemsOf(inForce.data).find((i) => i.key === value.itemKey) : undefined;
  if (!item) throw new NotFoundError('errors.tax.noSuchItem');
  const proofs =
    (await proofsOf(s, [person.personId], rules.label)).get(person.personId)?.get(item.key) ?? [];
  if (proofs.length === 0) throw new ConflictError('errors.tax.noProof');
  // Added or withdrawn since the screen was opened: look again before deciding.
  if (proofs.length !== value.proofIds.length || proofs.some((p) => !value.proofIds.includes(p.id)))
    throw new ConflictError('errors.tax.proofsChanged');
  let amountEnc: string | null = null;
  let reason: string | null = null;
  if (value.outcome === 'accepted') {
    if (value.amount === undefined) throw new ValidationError('errors.tax.badAmount');
    if (BigInt(value.amount) > item.declared)
      throw new ValidationError('errors.tax.moreThanDeclared');
    let previous: Parameters<typeof sealAmount>[1]['previous'];
    if (item.key === PREVIOUS_ITEM) {
      const statement = inForce!.data.previousEmployer!;
      const upTo = (given: string | undefined, declared: string): bigint => {
        if (given === undefined) {
          if (BigInt(declared) > 0n) throw new ValidationError('errors.tax.badAmount');
          return 0n;
        }
        if (BigInt(given) > BigInt(declared))
          throw new ValidationError('errors.tax.moreThanDeclared');
        return BigInt(given);
      };
      previous = {
        basis: previousBasis(inForce!.data)!,
        exemptions: upTo(value.exemptions, statement.exemptions),
        professionalTax: upTo(value.professionalTax, statement.professionalTax),
      };
    }
    amountEnc = await sealAmount(s, {
      amount: BigInt(value.amount),
      ...(previous ? { previous } : {}),
    });
  } else {
    reason = value.reason ?? '';
    if (reason.length < 5) throw new ValidationError('errors.tax.reasonNeeded');
    assertNoSensitiveText('reason', reason);
  }
  const had = (await latestDecisions(s, [person.personId], rules.label))
    .get(person.personId)
    ?.get(item.key);
  const [row] = await s.tx
    .insert(taxProofDecisions)
    .values({
      orgId: s.actor.orgId,
      personId: person.personId,
      taxYear: rules.label,
      itemKey: item.key,
      decisionNo: (had?.decisionNo ?? 0) + 1,
      outcome: value.outcome,
      amountEnc,
      reason,
      proofIds: proofs.map((p) => p.id),
      decidedBy: s.actor.userId!,
    })
    .returning({ id: taxProofDecisions.id });
  // Neither the item nor the amount: either would say what the person spends on.
  await s.audit({
    action: value.outcome === 'accepted' ? 'accept' : 'reject',
    entityType: AUDIT.decision,
    entityId: row!.id,
    metadata: { taxYear: rules.label },
  });
  if (value.outcome === 'rejected' && person.userId)
    await notify(s, {
      event: EVENTS.proofRejected,
      recipients: [person.userId],
      vars: {},
      link: { path: `/staff/me/tax?year=${rules.label}` },
    });
}
