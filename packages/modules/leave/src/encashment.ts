import { and, desc, eq, inArray, isNull, sql, isNotNull } from '@solarhr/db/orm';
import {
  approvalRequests,
  leaveEncashments,
  leaveRequests,
  leaveTypes,
  payrollAdjustmentTypes,
  payrollRuns,
  people,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  ValidationError,
  defineApprovalEntity,
  getFieldCipher,
  hasPermission,
  submitForApproval,
  withdrawRequestAsSystem,
  type ScopedSession,
} from '@solarhr/core';
import { loadDirectory } from '@solarhr/module-attendance';
import { now as clockNow } from './clock';
import { AUDIT, ENCASHMENT_ENTITY, ENCASHMENT_PURPOSE, WAITING_STATUSES } from './constants';
import { listLeaveTypes, typeIneligibility } from './leave-types';
import { ledgerLines, postLedgerEntry } from './ledger';
import { leavePermissions as p } from './permissions';
import { orgToday, ownPerson, personFacts, trustedSession, visiblePeopleIds } from './person';
import { policyBook, readLeavePolicy } from './policy';
import { encashmentsResource } from './resources';
import { reopen } from './reopen';
import { readLeaveSettings } from './settings';
import { unclosedYearEndMilli } from './year-end';
import { availableMilli, encashableMilli, leaveYearOf, readTypeRules } from './pure';

/*
 * Leave paid instead of taken. Approval holds the days; they leave the balance only when the pay run
 * that pays them is locked, and are free again if the request is refused. The amount is computed by
 * the formula of the settlement policy (the same one a leaver's balance is valued by) and paid under a
 * payroll catalogue entry, which says how it is treated for wages and tax. The amount is stored
 * encrypted; only a reader who may see that person's payslip sees it.
 */

export interface EncashmentValue {
  /** Paise. */
  amount: bigint;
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

export const hasEncashmentValuer = (): boolean => valuer !== null;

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

/** Whether the key names a payroll catalogue entry that can pay an earning. */
export async function payComponentExists(t: ScopedSession, key: string): Promise<boolean> {
  const [row] = await t.tx
    .select({ id: payrollAdjustmentTypes.id })
    .from(payrollAdjustmentTypes)
    .where(
      and(
        eq(payrollAdjustmentTypes.orgId, t.actor.orgId),
        eq(payrollAdjustmentTypes.key, key),
        eq(payrollAdjustmentTypes.kind, 'earning'),
        eq(payrollAdjustmentTypes.active, true),
      ),
    );
  return !!row;
}

/** Days asked for or approved that have not yet left the balance: they are spoken for. */
export async function heldEncashmentMilli(
  t: ScopedSession,
  personId: string,
  leaveTypeId: string,
  excludeId?: string,
  /** Only holds made in the leave year that starts here, or before it. */
  madeUpTo?: string,
): Promise<number> {
  const rows = await t.tx
    .select({
      id: leaveEncashments.id,
      milli: leaveEncashments.milliDays,
      yearFrom: leaveEncashments.yearFrom,
    })
    .from(leaveEncashments)
    .where(
      and(
        eq(leaveEncashments.orgId, t.actor.orgId),
        eq(leaveEncashments.personId, personId),
        eq(leaveEncashments.leaveTypeId, leaveTypeId),
        inArray(leaveEncashments.status, ['pending', 'sent_back', 'approved']),
        isNull(leaveEncashments.debitedAt),
      ),
    );
  return rows
    .filter((r) => r.id !== excludeId && (madeUpTo === undefined || r.yearFrom <= madeUpTo))
    .reduce((sum, r) => sum + r.milli, 0);
}

async function waitingLeaveMilli(
  t: ScopedSession,
  personId: string,
  leaveTypeId: string,
): Promise<number> {
  const rows = await t.tx
    .select({ milli: leaveRequests.milliDays })
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.orgId, t.actor.orgId),
        eq(leaveRequests.personId, personId),
        eq(leaveRequests.leaveTypeId, leaveTypeId),
        inArray(leaveRequests.status, [...WAITING_STATUSES]),
      ),
    );
  return rows.reduce((sum, r) => sum + r.milli, 0);
}

export interface EncashOption {
  leaveTypeId: string;
  typeName: string;
  availableMilli: number;
  encashableMilli: number;
  /** Approved days waiting for a pay run. */
  heldMilli: number;
  keepDays: number;
  maxDaysPerYear: number;
}

/** What one person may ask to be paid for today, type by type. */
async function optionsFor(
  t: ScopedSession,
  personId: string,
  today: string,
  excludeId?: string,
): Promise<EncashOption[]> {
  const settings = await readLeaveSettings(t);
  const year = leaveYearOf(today, settings.yearStarts);
  const facts = (await personFacts(t, [personId], today)).get(personId);
  if (!facts) return [];
  const book = await policyBook(t);
  const seat = (await loadDirectory(t, [personId], today, today)).seatOf(personId, today);
  const out: EncashOption[] = [];
  for (const type of await listLeaveTypes(t, { asOf: today })) {
    const rules = readTypeRules(type.version?.rules);
    const rule = rules.encashment;
    if (!type.version || !rule?.onRequest || type.category === 'comp_off') continue;
    if (typeIneligibility(type.version, facts)) continue;
    const lines = (await ledgerLines(t, personId, type.id)).map((x) => x.line);
    const earlier = await t.tx
      .select({ id: leaveEncashments.id, milli: leaveEncashments.milliDays })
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
    const policy = readLeavePolicy(book, {
      gradeCode: seat?.gradeCode ?? null,
      typeCode: type.code,
      date: today,
    });
    // Days about to lapse or be paid by the year end are not paid a second way.
    const available =
      availableMilli(lines, today) -
      (await unclosedYearEndMilli(t, {
        personId,
        leaveTypeId: type.id,
        capMilli: policy?.capMilli ?? 0,
        from: today,
      }));
    const held = await heldEncashmentMilli(t, personId, type.id, excludeId);
    out.push({
      leaveTypeId: type.id,
      typeName: type.name,
      availableMilli: available,
      encashableMilli: encashableMilli({
        availableMilli: available,
        pendingMilli: held + (await waitingLeaveMilli(t, personId, type.id)),
        keepMilli: Math.round(rule.keepDays * 1000),
        maxPerYearMilli: Math.round(rule.maxDaysPerYear * 1000),
        usedThisYearMilli: earlier
          .filter((r) => r.id !== excludeId)
          .reduce((sum, r) => sum + r.milli, 0),
      }),
      heldMilli: held,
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
  // The same lock a leave request takes, so the two cannot spend the same days.
  await s.tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${'leave:' + personId}, 0))`,
  );
  // A leaver's balance is paid with the final dues; no run would pay this.
  if ((await personFacts(t, [personId], today)).get(personId)?.exitDate) {
    throw new ConflictError('errors.leave.leaving');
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
  const type = (await listLeaveTypes(t, { asOf: today })).find((x) => x.id === input.leaveTypeId)!;
  const component = readTypeRules(type.version?.rules).payComponent;
  if (!component || !(await payComponentExists(t, component))) {
    throw new ConflictError('errors.leave.noEncashmentComponent');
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
    componentKey: component,
    ruleVersionIds: value.versionIds,
    source: 'request',
    yearFrom: leaveYearOf(today, settings.yearStarts).from,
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

/**
 * What a pay run does with an encashment is for its hooks alone, which act as the system: no
 * signed-in person's session can claim one, take its days or mark it paid.
 */
function requireHook(t: ScopedSession): void {
  if (t.actor.kind !== 'system') throw new AccessDeniedError();
}

/** Encashments still waiting for a pay run: approved and not yet taken from the balance. */
const unpaid = (t: ScopedSession) =>
  and(
    eq(leaveEncashments.orgId, t.actor.orgId),
    eq(leaveEncashments.status, 'approved'),
    isNull(leaveEncashments.debitedAt),
  );

/** A pay run takes these encashments and gives up any other it held before. */
export async function claimEncashments(
  t: ScopedSession,
  runId: string,
  ids: readonly string[],
): Promise<void> {
  requireHook(t);
  await t.tx
    .update(leaveEncashments)
    .set({ payRunId: null })
    .where(and(unpaid(t), eq(leaveEncashments.payRunId, runId)));
  if (ids.length === 0) return;
  await t.tx
    .update(leaveEncashments)
    .set({ payRunId: runId })
    .where(and(unpaid(t), inArray(leaveEncashments.id, [...ids])));
}

/** Left out of its run: the days stay held and a later run takes them. */
export async function releaseEncashment(t: ScopedSession, id: string): Promise<void> {
  requireHook(t);
  await t.tx
    .update(leaveEncashments)
    .set({ payRunId: null })
    .where(and(unpaid(t), eq(leaveEncashments.id, id)));
}

/** The run that carried it has been paid. Only one whose days are taken; a second call adds nothing. */
export async function markEncashmentPaid(
  t: ScopedSession,
  id: string,
  runId: string,
): Promise<void> {
  requireHook(t);
  const done = await t.tx
    .update(leaveEncashments)
    .set({ status: 'paid', paidAt: new Date() })
    .where(
      and(
        eq(leaveEncashments.orgId, t.actor.orgId),
        eq(leaveEncashments.id, id),
        eq(leaveEncashments.status, 'approved'),
        isNotNull(leaveEncashments.debitedAt),
      ),
    )
    .returning({ id: leaveEncashments.id });
  if (done.length === 0) return;
  await t.audit({
    action: 'leave.encashment.paid',
    entityType: AUDIT.encashment,
    entityId: id,
    metadata: { runId },
  });
}

/**
 * Takes an approved encashment's days out of the balance: called when the pay run that pays it is
 * locked. A second call adds nothing.
 */
export async function debitEncashment(
  t: ScopedSession,
  id: string,
  actorUserId: string | null,
): Promise<void> {
  requireHook(t);
  const [row] = await t.tx
    .select()
    .from(leaveEncashments)
    .where(and(eq(leaveEncashments.orgId, t.actor.orgId), eq(leaveEncashments.id, id)))
    .for('update');
  if (!row || row.status !== 'approved' || row.debitedAt) return;
  const today = await orgToday(t);
  await postLedgerEntry(t, {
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
    createdBy: actorUserId,
  });
  await t.tx
    .update(leaveEncashments)
    .set({ debitedAt: new Date() })
    .where(eq(leaveEncashments.id, row.id));
}

/**
 * A person who leaves before any run has paid an encashment has it cancelled: its days were never
 * taken from the balance, so the final settlement pays them once, by its own rule. A request still
 * waiting is withdrawn too. One that already sits on a locked run's pay line (a held pay) is money
 * committed: its days are taken, so the settlement does not pay them again. Runs as the system.
 */
export async function closeLeaversEncashments(t: ScopedSession, today: string): Promise<number> {
  const rows = await t.tx
    .select({ row: leaveEncashments, run: payrollRuns.status })
    .from(leaveEncashments)
    .leftJoin(payrollRuns, eq(payrollRuns.id, leaveEncashments.payRunId))
    .where(
      and(
        eq(leaveEncashments.orgId, t.actor.orgId),
        inArray(leaveEncashments.status, ['pending', 'sent_back', 'approved']),
        isNull(leaveEncashments.debitedAt),
      ),
    );
  if (rows.length === 0) return 0;
  const facts = await personFacts(
    t,
    rows.map((r) => r.row.personId),
    today,
  );
  let closed = 0;
  for (const { row, run } of rows) {
    const exit = facts.get(row.personId)?.exitDate;
    if (!exit || exit >= today) continue;
    if (run === 'locked' || run === 'paid') {
      await debitEncashment(t, row.id, null);
      continue;
    }
    if (row.status === 'approved') {
      await t.tx
        .update(leaveEncashments)
        .set({ status: 'withdrawn', payRunId: null })
        .where(eq(leaveEncashments.id, row.id));
    } else {
      const [approval] = await t.tx
        .select({ id: approvalRequests.id })
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.orgId, t.actor.orgId),
            eq(approvalRequests.entityType, ENCASHMENT_ENTITY),
            eq(approvalRequests.entityId, row.id),
          ),
        );
      if (!approval) continue;
      await withdrawRequestAsSystem(t, approval.id, {
        comment: 'The person has left; the final settlement pays the balance.',
        causedBy: { entityType: AUDIT.encashment, entityId: row.id },
      });
    }
    await t.audit({
      action: 'leave.encashment.left_to_settlement',
      entityType: AUDIT.encashment,
      entityId: row.id,
      after: { personId: row.personId },
    });
    closed += 1;
  }
  return closed;
}

export interface EncashmentView {
  id: string;
  personId: string;
  personName: string;
  typeName: string;
  milliDays: number;
  source: string;
  status: string;
  /** The signed-in person's own. */
  mine: boolean;
  /** Paise as text, only for a reader who may see the person's payslip. */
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
  const ids = [...new Set(rows.map((r) => r.personId))];
  const names = await t.tx
    .select({ id: people.id, name: people.fullName, userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), inArray(people.id, ids)));
  const types = await t.tx
    .select({ id: leaveTypes.id, name: leaveTypes.name })
    .from(leaveTypes)
    .where(eq(leaveTypes.orgId, s.actor.orgId));
  // The same permissions a payslip's figures need: one's own, or both rights over the person.
  const payslips = new Set(
    hasPermission(s.actor, 'payroll.payslip.read') && hasPermission(s.actor, 'payroll.result.read')
      ? await visiblePeopleIds(s, ids, 'payroll.payslip.read')
      : [],
  );
  const ownPayslip = hasPermission(s.actor, 'payroll.payslip.own');
  const out: EncashmentView[] = [];
  for (const row of rows) {
    const person = names.find((n) => n.id === row.personId);
    const mine = !!person?.userId && person.userId === s.actor.userId;
    const maySee = payslips.has(row.personId) || (mine && ownPayslip);
    out.push({
      id: row.id,
      personId: row.personId,
      personName: person?.name ?? '',
      typeName: types.find((x) => x.id === row.leaveTypeId)?.name ?? '',
      milliDays: row.milliDays,
      source: row.source,
      status: row.status,
      mine,
      amount: maySee && row.amountEnc ? String(await openAmount(t, row.amountEnc)) : null,
      createdAt: row.createdAt.toISOString(),
      paidAt: row.paidAt?.toISOString() ?? null,
    });
  }
  return out;
}

/** Declares the encashment approval once, at import. */
export function registerEncashmentApproval(): void {
  const current = async (t: ScopedSession, id: string) => {
    const [row] = await t.tx
      .select()
      .from(leaveEncashments)
      .where(and(eq(leaveEncashments.orgId, t.actor.orgId), eq(leaveEncashments.id, id)))
      .for('update');
    if (!row) throw new ValidationError('errors.leave.notFound');
    return reopen(row, () => t.update(encashmentsResource, id, { status: 'pending' }));
  };
  const close = async (
    t: ScopedSession,
    id: string,
    status: 'rejected' | 'sent_back' | 'withdrawn',
  ) => {
    if (status !== 'withdrawn') await current(t, id);
    await t.update(encashmentsResource, id, { status, decidedAt: new Date() });
  };
  defineApprovalEntity({
    entityType: ENCASHMENT_ENTITY,
    subject: 'person',
    readPermission: p['leave.encashment.read'],
    // A leaver's request is closed by the nightly job.
    systemWithdrawable: true,
    onApproved: async ({ trusted, request }) => {
      const row = await current(trusted, request.entityId);
      if (row.status !== 'pending') throw new ConflictError('errors.leave.notPending');
      // What could have changed since it was asked: days taken, requested or about to lapse.
      const option = (
        await optionsFor(trusted, row.personId, await orgToday(trusted), row.id)
      ).find((o) => o.leaveTypeId === row.leaveTypeId);
      if (!option || row.milliDays > option.encashableMilli) {
        throw new ConflictError('errors.leave.insufficient');
      }
      await trusted.update(encashmentsResource, row.id, {
        status: 'approved',
        decidedAt: new Date(),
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
