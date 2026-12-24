import { and, desc, eq, inArray } from '@solarhr/db/orm';
import { leaveEncashments, leaveTypes, people } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  ValidationError,
  defineApprovalEntity,
  getFieldCipher,
  hasPermission,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import { loadDirectory } from '@solarhr/module-attendance';
import { now as clockNow } from './clock';
import { AUDIT, ENCASHMENT_ENTITY, ENCASHMENT_PURPOSE } from './constants';
import { listLeaveTypes, typeIneligibility } from './leave-types';
import { ledgerLines, postLedgerEntry } from './ledger';
import { leavePermissions as p } from './permissions';
import { orgToday, ownPerson, personFacts, trustedSession } from './person';
import { encashmentsResource } from './resources';
import { readLeaveSettings } from './settings';
import { availableMilli, encashableMilli, leaveYearOf, readTypeRules } from './pure';

/*
 * Leave paid instead of taken. The days leave the balance when a second person approves; the amount
 * is computed by the formula of the settlement policy (the same one a leaver's balance is valued by)
 * and paid through a payroll run. The amount is stored encrypted and shown only to its owner.
 */

export interface EncashmentValue {
  /** Paise. */
  amount: bigint;
  wageCategory: string;
  versionIds: string[];
}

/** Why a person's days cannot be valued (a key under `errors.leave`). */
export type ValuationProblem = { problem: 'noPayOnRecord' | 'noEncashmentFormula' };

export type EncashmentValuer = (
  t: ScopedSession,
  input: { personId: string; milliDays: number; date: string },
) => Promise<EncashmentValue | ValuationProblem>;

let valuer: EncashmentValuer | null = null;

/** The payroll side registers how days are valued (`@solarhr/module-leave-pay`). */
export function registerEncashmentValuer(next: EncashmentValuer | null): void {
  valuer = next;
}

export async function valueEncashment(
  t: ScopedSession,
  input: { personId: string; milliDays: number; date: string },
): Promise<EncashmentValue | ValuationProblem | { problem: 'encashmentNotAvailable' }> {
  return valuer ? valuer(t, input) : { problem: 'encashmentNotAvailable' };
}

export const sealAmount = (t: ScopedSession, amount: bigint): Promise<string> =>
  getFieldCipher().encrypt(String(amount), { orgId: t.actor.orgId, purpose: ENCASHMENT_PURPOSE });

export const openAmount = async (t: ScopedSession, envelope: string): Promise<bigint> =>
  BigInt(
    await getFieldCipher().decrypt(envelope, {
      orgId: t.actor.orgId,
      purpose: ENCASHMENT_PURPOSE,
    }),
  );

/** Days of encashment still waiting for a decision (they are spoken for). */
export async function pendingEncashmentMilli(
  t: ScopedSession,
  personId: string,
  leaveTypeId: string,
): Promise<number> {
  const rows = await t.tx
    .select({ milli: leaveEncashments.milliDays })
    .from(leaveEncashments)
    .where(
      and(
        eq(leaveEncashments.orgId, t.actor.orgId),
        eq(leaveEncashments.personId, personId),
        eq(leaveEncashments.leaveTypeId, leaveTypeId),
        inArray(leaveEncashments.status, ['pending', 'sent_back']),
      ),
    );
  return rows.reduce((sum, r) => sum + r.milli, 0);
}

export interface EncashOption {
  leaveTypeId: string;
  typeName: string;
  availableMilli: number;
  encashableMilli: number;
  keepDays: number;
  maxDaysPerYear: number;
}

/** What one person may ask to be paid for today, type by type. */
async function optionsFor(
  t: ScopedSession,
  personId: string,
  today: string,
): Promise<EncashOption[]> {
  const settings = await readLeaveSettings(t);
  const year = leaveYearOf(today, settings.yearStartMonth);
  const facts = (await personFacts(t, [personId], today)).get(personId);
  if (!facts) return [];
  const out: EncashOption[] = [];
  for (const type of await listLeaveTypes(t, { asOf: today })) {
    const rule = readTypeRules(type.version?.rules).encashment;
    if (!type.version || !rule?.onRequest || type.category === 'comp_off') continue;
    if (typeIneligibility(type.version, facts)) continue;
    const lines = (await ledgerLines(t, personId, type.id)).map((x) => x.line);
    const earlier = await t.tx
      .select({ milli: leaveEncashments.milliDays, status: leaveEncashments.status })
      .from(leaveEncashments)
      .where(
        and(
          eq(leaveEncashments.orgId, t.actor.orgId),
          eq(leaveEncashments.personId, personId),
          eq(leaveEncashments.leaveTypeId, type.id),
          eq(leaveEncashments.source, 'request'),
          eq(leaveEncashments.yearFrom, year.from),
          inArray(leaveEncashments.status, ['pending', 'sent_back', 'approved', 'paid']),
        ),
      );
    const available = availableMilli(lines, today);
    out.push({
      leaveTypeId: type.id,
      typeName: type.name,
      availableMilli: available,
      encashableMilli: encashableMilli({
        availableMilli: available,
        pendingMilli: await pendingEncashmentMilli(t, personId, type.id),
        keepMilli: Math.round(rule.keepDays * 1000),
        maxPerYearMilli: Math.round(rule.maxDaysPerYear * 1000),
        usedThisYearMilli: earlier.reduce((sum, r) => sum + r.milli, 0),
      }),
      keepDays: rule.keepDays,
      maxDaysPerYear: rule.maxDaysPerYear,
    });
  }
  return out;
}

/** The signed-in person's options. Needs `leave.encashment.request`. */
export async function myEncashOptions(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<EncashOption[]> {
  if (!hasPermission(s.actor, p['leave.encashment.request'])) throw new AccessDeniedError();
  const { personId } = await ownPerson(s);
  return optionsFor(trustedSession(s), personId, await orgToday(s, options.now ?? clockNow()));
}

/** Asks for some of your own leave to be paid. Another person approves. */
export async function requestEncashment(
  s: ScopedSession,
  input: { leaveTypeId: string; milliDays: number },
  options: { now?: Date } = {},
): Promise<{ id: string }> {
  if (!hasPermission(s.actor, p['leave.encashment.request'])) throw new AccessDeniedError();
  const at = options.now ?? clockNow();
  const { personId } = await ownPerson(s);
  const t = trustedSession(s);
  const today = await orgToday(s, at);
  if (!Number.isInteger(input.milliDays) || input.milliDays <= 0 || input.milliDays % 500 !== 0) {
    throw new ValidationError('errors.leave.badEncashDays');
  }
  const option = (await optionsFor(t, personId, today)).find(
    (o) => o.leaveTypeId === input.leaveTypeId,
  );
  if (!option) throw new ValidationError('errors.leave.notEncashable');
  if (input.milliDays > option.encashableMilli) {
    throw Object.assign(new ConflictError('errors.leave.encashTooMany'), {
      params: { days: option.encashableMilli / 1000 },
    });
  }
  const value = await valueEncashment(t, { personId, milliDays: input.milliDays, date: today });
  if ('problem' in value) throw new ConflictError(`errors.leave.${value.problem}`);
  const settings = await readLeaveSettings(t);
  const seat = (await loadDirectory(t, [personId], today, today)).seatOf(personId, today);
  const row = await s.create(encashmentsResource, {
    personId,
    leaveTypeId: input.leaveTypeId,
    milliDays: input.milliDays,
    amountEnc: await sealAmount(t, value.amount),
    wageCategory: value.wageCategory,
    ruleVersionIds: value.versionIds,
    source: 'request',
    yearFrom: leaveYearOf(today, settings.yearStartMonth).from,
    status: 'pending',
    legalEntityId: seat?.legalEntityId ?? null,
    departmentId: seat?.departmentId ?? null,
  });
  await submitForApproval(
    s,
    {
      entityType: ENCASHMENT_ENTITY,
      entityId: row.id,
      makerId: s.actor.userId!,
      title: 'Leave paid instead of taken',
      facts: {
        subjectId: personId,
        ...(seat?.legalEntityId ? { legalEntityId: seat.legalEntityId } : {}),
        ...(seat?.departmentId ? { departmentId: seat.departmentId } : {}),
        days: input.milliDays / 1000,
      },
    },
    { now: at },
  );
  return { id: row.id };
}

export interface EncashmentView {
  id: string;
  personId: string;
  personName: string;
  typeName: string;
  milliDays: number;
  source: string;
  status: string;
  /** Paise as text, only on the signed-in person's own rows. */
  amount: string | null;
  createdAt: string;
  paidAt: string | null;
}

/** Encashments in scope, newest first. Needs `leave.encashment.read`. */
export async function listEncashments(s: ScopedSession): Promise<EncashmentView[]> {
  const rows = await s.list(encashmentsResource, {
    orderBy: [desc(leaveEncashments.createdAt)],
    limit: 500,
  });
  if (rows.length === 0) return [];
  const t = trustedSession(s);
  const names = await t.tx
    .select({ id: people.id, name: people.fullName, userId: people.userId })
    .from(people)
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        inArray(people.id, [...new Set(rows.map((r) => r.personId))]),
      ),
    );
  const types = await t.tx
    .select({ id: leaveTypes.id, name: leaveTypes.name })
    .from(leaveTypes)
    .where(eq(leaveTypes.orgId, s.actor.orgId));
  const out: EncashmentView[] = [];
  for (const row of rows) {
    const person = names.find((n) => n.id === row.personId);
    const mine = !!person?.userId && person.userId === s.actor.userId;
    out.push({
      id: row.id,
      personId: row.personId,
      personName: person?.name ?? '',
      typeName: types.find((x) => x.id === row.leaveTypeId)?.name ?? '',
      milliDays: row.milliDays,
      source: row.source,
      status: row.status,
      amount: mine && row.amountEnc ? String(await openAmount(t, row.amountEnc)) : null,
      createdAt: row.createdAt.toISOString(),
      paidAt: row.paidAt?.toISOString() ?? null,
    });
  }
  return out;
}

/** Declares the encashment approval once, at import. */
export function registerEncashmentApproval(): void {
  const close = async (
    t: ScopedSession,
    id: string,
    status: 'rejected' | 'sent_back' | 'withdrawn',
  ) => {
    await t.update(encashmentsResource, id, { status, decidedAt: new Date() });
  };
  defineApprovalEntity({
    entityType: ENCASHMENT_ENTITY,
    subject: 'person',
    readPermission: p['leave.encashment.read'],
    onApproved: async ({ session, trusted, request }) => {
      const [row] = await trusted.tx
        .select()
        .from(leaveEncashments)
        .where(
          and(
            eq(leaveEncashments.orgId, trusted.actor.orgId),
            eq(leaveEncashments.id, request.entityId),
          ),
        )
        .for('update');
      if (!row) throw new ValidationError('errors.leave.notFound');
      if (row.status !== 'pending') throw new ConflictError('errors.leave.notPending');
      const today = await orgToday(trusted);
      const lines = (await ledgerLines(trusted, row.personId, row.leaveTypeId)).map((x) => x.line);
      if (availableMilli(lines, today) < row.milliDays) {
        throw new ConflictError('errors.leave.insufficient');
      }
      await trusted.update(encashmentsResource, row.id, {
        status: 'approved',
        decidedAt: new Date(),
      });
      await postLedgerEntry(trusted, {
        personId: row.personId,
        leaveTypeId: row.leaveTypeId,
        kind: 'debit',
        milliDays: -row.milliDays,
        effectiveOn: today,
        sourceType: 'encashment',
        sourceId: row.id,
        idempotencyKey: `encashment:${row.id}`,
        explanation: [
          {
            code: 'encashment.paid',
            params: { milliDays: row.milliDays },
            versionIds: row.ruleVersionIds,
          },
        ],
        versionIds: row.ruleVersionIds,
        legalEntityId: row.legalEntityId,
        departmentId: row.departmentId,
        createdBy: session.actor.userId,
      });
      await trusted.audit({
        action: 'leave.encashment.approve',
        entityType: AUDIT.encashment,
        entityId: row.id,
        after: { personId: row.personId, milliDays: row.milliDays },
      });
    },
    onRejected: async ({ trusted, request }) => close(trusted, request.entityId, 'rejected'),
    onSentBack: async ({ trusted, request }) => close(trusted, request.entityId, 'sent_back'),
    onWithdrawn: async ({ trusted, request }) => close(trusted, request.entityId, 'withdrawn'),
  });
}
