import { and, desc, eq, inArray, isNull, lte, max, or, sql } from '@solarhr/db/orm';
import {
  legalEntityBankAccounts,
  payrollBankFiles,
  payrollBankLayouts,
  payrollPayments,
  payrollPaymentEvents,
} from '@solarhr/db';
import {
  approveRequest,
  bankAccountsResource,
  ConflictError,
  defineApprovalEntity,
  getFieldCipher,
  NotFoundError,
  rejectRequest,
  submitForApproval,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { requestDownload, storeDocument, type DocumentDeps } from '@solarhr/core/documents';
import { revealPayoutAccounts } from '@solarhr/module-people';
import { getRun, runsResource } from '@solarhr/module-payroll-run';
import { approvalRequests } from '@solarhr/db';
import { AUDIT, DOC_TYPES, FILE_ACCESS, RELEASE_ENTITY, SEAL } from './constants';
import { can, delegated, namesOf, require_, sealJson, T, unsealJson } from './context';
import {
  layoutSchema,
  monthLabel,
  paymentReference,
  REFERENCE_MAX,
  REFERENCE_ORDINAL_AT,
  REFERENCE_ROWS_MAX,
  renderBankFile,
  validateLayout,
  type FileProblem,
  type LayoutDefinition,
  type PayoutRow,
} from './pure';
import { loadRegisterPeople } from './register';

/*
 * Bank layouts and payout files. A layout is data. A file holds full account numbers, so it is made
 * only by someone with its own permission, stored as a restricted document, and cannot be downloaded
 * until a second person has released it. Every step is audited with counts and the control hash,
 * never an account number.
 */

const ACCOUNT_PURPOSE = 'legal_entity_bank_accounts.account_number';

export interface LayoutRow {
  id: string;
  key: string;
  name: string;
  version: number;
  active: boolean;
  kind: LayoutDefinition['kind'];
  definition: LayoutDefinition;
}

const toLayout = (r: typeof payrollBankLayouts.$inferSelect): LayoutRow => {
  const definition = layoutSchema.parse(r.definition);
  return {
    id: r.id,
    key: r.key,
    name: r.name,
    version: r.version,
    active: r.active,
    kind: definition.kind,
    definition,
  };
};

export async function listLayouts(s: ScopedSession): Promise<LayoutRow[]> {
  require_(s, 'payroll.bankfile.read');
  const rows = await s.tx
    .select()
    .from(payrollBankLayouts)
    .where(eq(payrollBankLayouts.orgId, s.actor.orgId))
    .orderBy(payrollBankLayouts.name);
  return rows.map(toLayout);
}

/** Adds a layout or changes one (a new version; files already made keep the layout they were made with). */
export async function saveLayout(
  s: ScopedSession,
  input: {
    id?: string | undefined;
    key: string;
    name: string;
    definition: unknown;
    active?: boolean | undefined;
  },
): Promise<LayoutRow> {
  require_(s, 'payroll.layout.manage');
  if (!/^[a-z][a-z0-9_]{1,40}$/.test(input.key))
    throw new ValidationError('errors.payrollOutputs.layoutKey');
  const name = input.name.trim();
  if (name.length < 2 || name.length > 80)
    throw new ValidationError('errors.payrollOutputs.layoutName');
  const parsed = layoutSchema.safeParse(input.definition);
  if (!parsed.success) throw new ValidationError('errors.payrollOutputs.layoutInvalid');
  if (validateLayout(parsed.data).length > 0)
    throw new ValidationError('errors.payrollOutputs.layoutInvalid');
  let saved: typeof payrollBankLayouts.$inferSelect | undefined;
  if (input.id) {
    const [existing] = await s.tx
      .select()
      .from(payrollBankLayouts)
      .where(and(eq(payrollBankLayouts.orgId, s.actor.orgId), eq(payrollBankLayouts.id, input.id)));
    if (!existing) throw new NotFoundError();
    [saved] = await s.tx
      .update(payrollBankLayouts)
      .set({
        name,
        definition: parsed.data as unknown as Record<string, unknown>,
        version: existing.version + 1,
        active: input.active ?? existing.active,
        updatedBy: s.actor.userId,
      })
      .where(eq(payrollBankLayouts.id, existing.id))
      .returning();
  } else {
    const [dup] = await s.tx
      .select({ id: payrollBankLayouts.id })
      .from(payrollBankLayouts)
      .where(
        and(eq(payrollBankLayouts.orgId, s.actor.orgId), eq(payrollBankLayouts.key, input.key)),
      );
    if (dup) throw new ConflictError('errors.payrollOutputs.layoutKeyTaken');
    [saved] = await s.tx
      .insert(payrollBankLayouts)
      .values({
        orgId: s.actor.orgId,
        key: input.key,
        name,
        definition: parsed.data as unknown as Record<string, unknown>,
        active: input.active ?? true,
        createdBy: s.actor.userId,
      })
      .returning();
  }
  if (!saved) throw new NotFoundError();
  const row = saved;
  await s.audit({
    action: input.id ? 'payroll.layout.changed' : 'payroll.layout.added',
    entityType: AUDIT.layout,
    entityId: row.id,
    metadata: { key: row.key, version: row.version },
  });
  return toLayout(row);
}

// ---------------------------------------------------------------------------------------------
// Debit accounts

export interface DebitAccountView {
  id: string;
  accountName: string;
  bankName: string;
  masked: string;
}

/** The company's own bank accounts (of the run's legal entity) a file may debit, active on the value date. */
export async function debitAccounts(
  s: ScopedSession,
  input: { runId: string; onDate: string },
): Promise<DebitAccountView[]> {
  require_(s, 'payroll.bankfile.read');
  const run = await s.get(runsResource, input.runId);
  const rows = await s.tx
    .select()
    .from(legalEntityBankAccounts)
    .where(
      and(
        eq(legalEntityBankAccounts.orgId, s.actor.orgId),
        eq(legalEntityBankAccounts.legalEntityId, run.legalEntityId),
        lte(legalEntityBankAccounts.effectiveFrom, input.onDate),
        or(
          isNull(legalEntityBankAccounts.effectiveTo),
          sql`${legalEntityBankAccounts.effectiveTo} >= ${input.onDate}`,
        ),
      ),
    );
  return rows.map((r) => ({
    id: r.id,
    accountName: r.accountName,
    bankName: r.bankName,
    masked: `XXXXXX${r.accountNumberLast4}`,
  }));
}

// ---------------------------------------------------------------------------------------------
// Making files

export interface BankFileView {
  id: string;
  batchNo: number;
  part: number;
  kind: 'original' | 'reissue';
  status: 'generated' | 'released' | 'void';
  layoutName: string;
  people: number;
  /** Paise as text; null for a reader without `payroll.result.read`. */
  total: string | null;
  controlHash: string;
  valueDate: string;
  madeBy: string | null;
  madeAt: string;
  releasedBy: string | null;
  releasedAt: string | null;
  debit: { accountName: string; masked: string } | null;
  approvalRequestId: string | null;
}

export type GenerateResult =
  | { ok: true; files: BankFileView[] }
  | { ok: false; reason: 'nothing_to_pay' }
  | { ok: false; reason: 'missing_accounts'; people: { personId: string; name: string }[] }
  | {
      ok: false;
      reason: 'file_problems';
      problems: {
        code: FileProblem['code'];
        field: string;
        personId: string | null;
        name: string | null;
      }[];
    };

/**
 * Makes the payout file(s) of a locked run for the people payable and not held. With `personIds` the
 * file is a re-issue for only those people (their last payment failed or returned). Refuses, listing
 * them, when anyone has no active bank account on the value date; shows the count, total and control
 * hash to compare with the bank's acknowledgement. The file waits for release by a second person.
 */
export async function generateBankFiles(
  s: ScopedSession,
  input: {
    runId: string;
    layoutId: string;
    debitAccountId: string;
    valueDate: string;
    personIds?: readonly string[] | undefined;
  },
  deps: DocumentDeps = {},
): Promise<GenerateResult> {
  require_(s, 'payroll.bankfile.generate');
  require_(s, 'payroll.result.read');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.valueDate))
    throw new ValidationError('errors.core.badDate');
  const run = await s.get(runsResource, input.runId);
  if (run.status !== 'locked' && run.status !== 'paid')
    throw new ConflictError('errors.payrollOutputs.notLocked');
  const [layoutRow] = await s.tx
    .select()
    .from(payrollBankLayouts)
    .where(
      and(eq(payrollBankLayouts.orgId, s.actor.orgId), eq(payrollBankLayouts.id, input.layoutId)),
    );
  if (!layoutRow || !layoutRow.active) throw new NotFoundError();
  const layout = layoutSchema.parse(layoutRow.definition);
  const debitRow = (
    await delegated(s, ['core.bank_account.read'])
      .tx.select()
      .from(legalEntityBankAccounts)
      .where(
        and(
          eq(legalEntityBankAccounts.orgId, s.actor.orgId),
          eq(legalEntityBankAccounts.id, input.debitAccountId),
          eq(legalEntityBankAccounts.legalEntityId, run.legalEntityId),
          lte(legalEntityBankAccounts.effectiveFrom, input.valueDate),
          or(
            isNull(legalEntityBankAccounts.effectiveTo),
            sql`${legalEntityBankAccounts.effectiveTo} >= ${input.valueDate}`,
          ),
        ),
      )
  )[0];
  if (!debitRow) throw new NotFoundError();

  const register = await loadRegisterPeople(s, input.runId);
  if (register.length === 0) throw new ConflictError('errors.payrollOutputs.notReady');
  const attempts = await s.tx
    .select()
    .from(payrollPayments)
    .where(and(eq(payrollPayments.orgId, s.actor.orgId), eq(payrollPayments.runId, input.runId)));
  const latest = new Map<string, (typeof attempts)[number]>();
  for (const a of attempts) {
    const was = latest.get(a.personId);
    if (!was || was.attempt < a.attempt) latest.set(a.personId, a);
  }
  const payable = register.filter((p) => p.state === 'included' && p.payNet > 0n);
  const reissue = input.personIds !== undefined;
  let chosen: typeof payable;
  if (reissue) {
    const wanted = new Set(input.personIds);
    chosen = payable.filter((p) => wanted.has(p.personId));
    if (chosen.length !== wanted.size) throw new NotFoundError();
    for (const p of chosen) {
      const last = latest.get(p.personId);
      if (!last || (last.status !== 'failed' && last.status !== 'returned'))
        throw new ConflictError('errors.payrollOutputs.notReissuable');
    }
  } else {
    chosen = payable.filter((p) => {
      const last = latest.get(p.personId);
      return !last || last.status === 'void';
    });
  }
  if (chosen.length === 0) return { ok: false, reason: 'nothing_to_pay' };

  const month = monthLabel(run.periodFrom);
  const { accounts, missing } = await revealPayoutAccounts(s, {
    personIds: chosen.map((p) => p.personId),
    onDate: input.valueDate,
    reason: `Bank file for ${month}`,
  });
  if (missing.length > 0) {
    const names = await namesOf(s, missing);
    return {
      ok: false,
      reason: 'missing_accounts',
      people: missing.map((personId) => ({ personId, name: names.get(personId) ?? '' })),
    };
  }
  const accountOf = new Map(accounts.map((a) => [a.personId, a]));
  const [{ batch } = { batch: 0 }] = await s.tx
    .select({ batch: max(payrollBankFiles.batchNo) })
    .from(payrollBankFiles)
    .where(eq(payrollBankFiles.runId, input.runId))
    .then((r) => r.map((x) => ({ batch: x.batch ?? 0 })));
  const batchNo = batch + 1;
  const ordinal = await runOrdinal(s, {
    runId: run.id,
    kind: run.kind,
    periodFrom: run.periodFrom,
  });
  // A reference part that does not fit its width is refused here, never cut short or repeated.
  if (ordinal > REFERENCE_MAX) throw new ConflictError('errors.payrollOutputs.tooManyRuns');
  if (batchNo > REFERENCE_MAX) throw new ConflictError('errors.payrollOutputs.tooManyFiles');
  if (chosen.length > REFERENCE_ROWS_MAX)
    throw new ConflictError('errors.payrollOutputs.tooManyRows');
  const rows: (PayoutRow & { personId: string; attempt: number })[] = chosen.map((p, i) => {
    const a = accountOf.get(p.personId)!;
    return {
      personId: p.personId,
      attempt: (latest.get(p.personId)?.attempt ?? 0) + 1,
      reference: paymentReference({
        periodFrom: run.periodFrom,
        kind: run.kind as Parameters<typeof paymentReference>[0]['kind'],
        ordinal,
        batch: batchNo,
        sequence: i + 1,
      }),
      beneficiaryName: a.holderName,
      accountNumber: a.accountNumber,
      ifsc: a.ifsc,
      bankName: a.bankName,
      accountType: a.accountType,
      amount: p.payNet,
    };
  });
  const debitNumber = await getFieldCipher().decrypt(debitRow.accountNumberEnc, {
    orgId: s.actor.orgId,
    purpose: ACCOUNT_PURPOSE,
  });
  const debitBank = debitRow.ifsc.slice(0, 4);
  const groups: (typeof rows)[] = layout.splitSameBank
    ? [
        rows.filter((r) => r.ifsc.slice(0, 4) === debitBank),
        rows.filter((r) => r.ifsc.slice(0, 4) !== debitBank),
      ].filter((g) => g.length > 0)
    : [rows];

  const ctxOf = (part: number) => ({
    debit: { number: debitNumber, ifsc: debitRow.ifsc, name: debitRow.accountName },
    valueDate: input.valueDate,
    fileDate: input.valueDate,
    batch: String(batchNo * 10 + part),
    periodFrom: run.periodFrom,
    payDate: run.payDate,
  });
  const built = groups.map((group, i) => renderBankFile(layout, ctxOf(i + 1), group));
  const problems = built.flatMap((b, gi) =>
    b.ok
      ? []
      : b.problems.map((p) => {
          const row = groups[gi]!.find((r) => r.reference === p.reference);
          return {
            code: p.code,
            field: p.field,
            personId: row?.personId ?? null,
            name: row ? (register.find((x) => x.personId === row.personId)?.name ?? null) : null,
          };
        }),
  );
  if (problems.length > 0) return { ok: false, reason: 'file_problems', problems };

  const views: BankFileView[] = [];
  for (const [index, file] of built.entries()) {
    if (!file.ok) continue;
    const part = index + 1;
    const stored = await storeDocument(
      delegated(s, [FILE_ACCESS.bank, 'documents.document.upload', 'documents.sensitive.read']),
      {
        typeKey: DOC_TYPES.bankFile,
        ownerEntityType: AUDIT.bankFile,
        ownerEntityId: input.runId,
        legalEntityId: run.legalEntityId,
        title: `Bank file ${month} batch ${batchNo}${groups.length > 1 ? `.${part}` : ''}`,
        fileName: `bank-file-${run.periodFrom.slice(0, 7)}-b${batchNo}${groups.length > 1 ? `-${part}` : ''}.${layout.fileExtension}`,
        mediaType: layout.fileExtension === 'csv' ? 'text/csv' : 'text/plain',
        bytes: file.bytes,
        source: 'generated',
      },
      deps,
    );
    const [row] = await guardReference(async () =>
      s.tx
        .insert(payrollBankFiles)
        .values({
          orgId: s.actor.orgId,
          runId: input.runId,
          layoutId: layoutRow.id,
          layoutSnapshot: layoutRow.definition,
          debitAccountId: debitRow.id,
          batchNo,
          part,
          kind: reissue ? 'reissue' : 'original',
          status: 'generated',
          personCount: file.count,
          totalEnc: await sealJson(s, SEAL.bankTotal, file.total),
          controlHash: file.controlHash,
          fileSha256: file.sha256,
          documentId: stored.document.id,
          valueDate: input.valueDate,
          madeBy: s.actor.userId!,
        })
        .returning(),
    );
    for (const r of groups[index]!) {
      await guardReference(async () =>
        s.tx.insert(payrollPayments).values({
          orgId: s.actor.orgId,
          runId: input.runId,
          personId: r.personId,
          bankFileId: row!.id,
          reference: r.reference,
          amountEnc: await sealJson(s, SEAL.amount, r.amount),
          bankAccountId: accountOf.get(r.personId)!.accountId,
          attempt: r.attempt,
          status: 'prepared',
        }),
      );
    }
    await submitForApproval(s, {
      entityType: RELEASE_ENTITY,
      entityId: row!.id,
      makerId: s.actor.userId!,
      title: `Release bank file for ${month}`,
      facts: { legalEntityId: run.legalEntityId },
    });
    await s.audit({
      action: 'payroll.bankfile.generated',
      entityType: AUDIT.bankFile,
      entityId: row!.id,
      metadata: {
        runId: input.runId,
        batch: batchNo,
        part,
        kind: row!.kind,
        count: file.count,
        total: file.total.toString(),
        controlHash: file.controlHash,
      },
    });
    views.push(await viewOf(s, row!));
  }
  return { ok: true, files: views };
}

/*
 * A payment reference names the run by its ordinal: its place among the organisation's runs of the
 * same kind and month, oldest first (`created_at`, then `id`, so two runs opened in the same instant
 * still differ). Pay groups and legal entities share the count, because the references share one
 * unique key per organisation (`payroll_payments_ref_uq`). It is worked out in the database alone; no
 * timestamp makes a round trip through JavaScript, which keeps milliseconds only.
 *
 * Cancelled runs count. A run is never deleted and keeps its place when cancelled, so cancelling one
 * moves no other run's ordinal. (Only a draft can be cancelled, so a cancelled run never made a file.)
 *
 * Once a run has made a file, its ordinal is read back from its own payments (void ones included,
 * since their references still hold the key), so it never changes afterwards, whatever is opened or
 * cancelled later. That can leave a later run's place taken: a clock set back between two runs gives
 * the second an earlier `created_at`, hence the place the first has already used. A run whose place
 * is taken gets the lowest ordinal no payment of the kind and month has used. Choosing is one at a
 * time per organisation, kind and month (the advisory lock, held until the file is committed), so two
 * runs never choose the same one. A clash that is still possible (two files of the same run made at
 * the same moment) meets a unique key and is refused in words by `guardReference`.
 */
async function runOrdinal(
  s: ScopedSession,
  run: { runId: string; kind: string; periodFrom: string },
): Promise<number> {
  const { start, length } = REFERENCE_ORDINAL_AT;
  const orgId = s.actor.orgId;
  // What every reference of this kind and month starts with, up to the ordinal.
  const prefix = paymentReference({
    periodFrom: run.periodFrom,
    kind: run.kind as Parameters<typeof paymentReference>[0]['kind'],
    ordinal: 1,
    batch: 1,
    sequence: 1,
  }).slice(0, start - 1);
  await s.tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`payroll.reference:${orgId}:${prefix}`}, 0))`,
  );
  const result = await s.tx.execute<{ ordinal: number | null }>(
    sql`with used as (
          select p.run_id, p.created_at, p.id,
                 substring(p.reference from ${start}::int for ${length}::int)::int as n
            from payroll_payments p
           where p.org_id = ${orgId}::uuid and starts_with(p.reference, ${prefix})
        ),
        place as (
          select ranked.n
            from (select r.id, row_number() over (order by r.created_at, r.id)::int as n
                    from payroll_runs r
                    join payroll_runs me
                      on me.org_id = r.org_id and me.kind = r.kind and me.period_from = r.period_from
                   where me.org_id = ${orgId}::uuid and me.id = ${run.runId}::uuid) ranked
           where ranked.id = ${run.runId}::uuid
        )
        select coalesce(
          (select u.n from used u where u.run_id = ${run.runId}::uuid order by u.created_at, u.id limit 1),
          (select place.n from place where place.n not in (select u.n from used u)),
          (select min(free.n) from generate_series(1, ${REFERENCE_MAX + 1}::int) as free(n)
            where exists (select 1 from place) and free.n not in (select u.n from used u))
        ) as ordinal`,
  );
  const ordinal = result.rows[0]?.ordinal;
  if (ordinal === null || ordinal === undefined) throw new NotFoundError();
  return Number(ordinal);
}

/** The database error (or one it wraps) with this SQLSTATE and constraint name, if any. */
function constraintOf(error: unknown, sqlState: string, name: string): boolean {
  for (let e: unknown = error, depth = 0; e && depth < 5; depth += 1) {
    const { code, constraint } = e as { code?: unknown; constraint?: unknown };
    if (code === sqlState && constraint === name) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

export const PAYMENT_REFERENCE_UNIQUE = 'payroll_payments_ref_uq';
/** A run's batch and part, and a person's attempt: met when two files of one run are made at once. */
const SAME_RUN_KEYS = ['payroll_bank_files_batch_uq', 'payroll_payments_attempt_uq'] as const;

/** Whether an error is the one-reference-per-organisation key of payments. */
export function isReferenceTaken(error: unknown): boolean {
  return constraintOf(error, '23505', PAYMENT_REFERENCE_UNIQUE);
}

/**
 * Runs a bank file or payment insert; a reference, batch or attempt already taken (by a file made at
 * the same moment, or a reference held by another run) becomes a refusal in words, never a raw error.
 * The whole file is then not made: the refusal rolls back the transaction.
 */
async function guardReference<R>(write: () => Promise<R>): Promise<R> {
  try {
    return await write();
  } catch (error) {
    if (isReferenceTaken(error) || SAME_RUN_KEYS.some((key) => constraintOf(error, '23505', key)))
      throw Object.assign(new ConflictError('errors.payrollOutputs.referenceTaken'), {
        cause: error,
      });
    throw error;
  }
}

async function viewOf(
  s: ScopedSession,
  row: typeof payrollBankFiles.$inferSelect,
): Promise<BankFileView> {
  return (await viewsOf(s, [row]))[0]!;
}

async function viewsOf(
  s: ScopedSession,
  rows: (typeof payrollBankFiles.$inferSelect)[],
): Promise<BankFileView[]> {
  if (rows.length === 0) return [];
  const layouts = await s.tx
    .select({ id: payrollBankLayouts.id, name: payrollBankLayouts.name })
    .from(payrollBankLayouts)
    .where(eq(payrollBankLayouts.orgId, s.actor.orgId));
  const layoutName = new Map(layouts.map((l) => [l.id, l.name]));
  const accounts = await delegated(s, ['core.bank_account.read'])
    .tx.select()
    .from(legalEntityBankAccounts)
    .where(eq(legalEntityBankAccounts.orgId, s.actor.orgId));
  const account = new Map(accounts.map((a) => [a.id, a]));
  const requests = await s.tx
    .select({ id: approvalRequests.id, entityId: approvalRequests.entityId })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, RELEASE_ENTITY),
        inArray(
          approvalRequests.entityId,
          rows.map((r) => r.id),
        ),
      ),
    );
  const requestOf = new Map(requests.map((r) => [r.entityId, r.id]));
  const users = await userNamesOf(s, [
    ...rows.map((r) => r.madeBy),
    ...rows.map((r) => r.releasedBy),
  ]);
  const showTotal = can(s, 'payroll.result.read');
  return Promise.all(
    rows.map(async (r) => {
      const acc = account.get(r.debitAccountId);
      return {
        id: r.id,
        batchNo: r.batchNo,
        part: r.part,
        kind: r.kind as BankFileView['kind'],
        status: r.status as BankFileView['status'],
        layoutName: layoutName.get(r.layoutId) ?? '',
        people: r.personCount,
        total: showTotal ? T(await unsealJson<bigint>(s, SEAL.bankTotal, r.totalEnc)) : null,
        controlHash: r.controlHash,
        valueDate: r.valueDate,
        madeBy: users.get(r.madeBy) ?? null,
        madeAt: r.madeAt.toISOString(),
        releasedBy: r.releasedBy ? (users.get(r.releasedBy) ?? null) : null,
        releasedAt: r.releasedAt?.toISOString() ?? null,
        debit: acc
          ? { accountName: acc.accountName, masked: `XXXXXX${acc.accountNumberLast4}` }
          : null,
        approvalRequestId: requestOf.get(r.id) ?? null,
      };
    }),
  );
}

async function userNamesOf(s: ScopedSession, ids: readonly (string | null)[]) {
  const { users } = await import('@solarhr/db');
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  if (list.length === 0) return new Map<string, string>();
  const rows = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.orgId, s.actor.orgId), inArray(users.id, list)));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** The bank files of a run (counts, totals, control hash, who made and released them). Needs `payroll.bankfile.read`. */
export async function listBankFiles(
  s: ScopedSession,
  input: { runId: string },
): Promise<BankFileView[]> {
  require_(s, 'payroll.bankfile.read');
  await s.get(runsResource, input.runId);
  const rows = await s.tx
    .select()
    .from(payrollBankFiles)
    .where(and(eq(payrollBankFiles.orgId, s.actor.orgId), eq(payrollBankFiles.runId, input.runId)))
    .orderBy(payrollBankFiles.batchNo, payrollBankFiles.part);
  return viewsOf(s, rows);
}

// ---------------------------------------------------------------------------------------------
// Release and download

/** Releases a file made by someone else (the approval engine refuses its maker). Needs `payroll.bankfile.release`. */
export async function releaseBankFile(
  s: ScopedSession,
  input: { fileId: string },
): Promise<BankFileView> {
  require_(s, 'payroll.bankfile.release');
  const file = await fileOf(s, input.fileId);
  if (file.status !== 'generated') throw new ConflictError('errors.payrollOutputs.notWaiting');
  const request = await requestIdOf(s, file.id);
  await approveRequest(s, request, { comment: null });
  return viewOf(s, await fileOf(s, file.id));
}

/** Sends a file back unreleased: it is void, its people are free to be put in a new file. */
export async function rejectBankFile(
  s: ScopedSession,
  input: { fileId: string; comment: string },
): Promise<BankFileView> {
  require_(s, 'payroll.bankfile.release');
  const file = await fileOf(s, input.fileId);
  if (file.status !== 'generated') throw new ConflictError('errors.payrollOutputs.notWaiting');
  await rejectRequest(s, await requestIdOf(s, file.id), { comment: input.comment });
  return viewOf(s, await fileOf(s, file.id));
}

async function fileOf(s: ScopedSession, id: string) {
  const [row] = await s.tx
    .select()
    .from(payrollBankFiles)
    .where(and(eq(payrollBankFiles.orgId, s.actor.orgId), eq(payrollBankFiles.id, id)));
  if (!row) throw new NotFoundError();
  await s.get(runsResource, row.runId);
  return row;
}

async function requestIdOf(s: ScopedSession, fileId: string): Promise<string> {
  const [r] = await s.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, RELEASE_ENTITY),
        eq(approvalRequests.entityId, fileId),
        eq(approvalRequests.status, 'pending'),
      ),
    )
    .orderBy(desc(approvalRequests.createdAt));
  if (!r) throw new ConflictError('errors.payrollOutputs.notWaiting');
  return r.id;
}

/** A short-lived link to a released file. Needs `payroll.bankfile.download`; every download is audited here and by the store. */
export async function downloadBankFile(
  s: ScopedSession,
  input: { fileId: string },
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  require_(s, 'payroll.bankfile.download');
  const file = await fileOf(s, input.fileId);
  if (file.status !== 'released') throw new ConflictError('errors.payrollOutputs.notReleased');
  const link = await requestDownload(
    delegated(s, [FILE_ACCESS.bank, 'documents.document.read', 'documents.sensitive.read']),
    file.documentId,
    {},
    deps,
  );
  await s.audit({
    action: 'payroll.bankfile.downloaded',
    entityType: AUDIT.bankFile,
    entityId: file.id,
    metadata: {
      runId: file.runId,
      batch: file.batchNo,
      part: file.part,
      controlHash: file.controlHash,
    },
  });
  return { url: link.url, fileName: link.fileName };
}

let registered = false;
/** Declares the release approval with the engine. Idempotent. */
export function registerBankApprovals(): void {
  if (registered) return;
  registered = true;
  defineApprovalEntity({
    entityType: RELEASE_ENTITY,
    subject: 'none',
    noSubjectReason: 'A bank file pays a whole run, not one person.',
    readPermission: 'payroll.bankfile.read',
    onApproved: async ({ session, trusted, request }) => {
      const [file] = await trusted.tx
        .select()
        .from(payrollBankFiles)
        .where(eq(payrollBankFiles.id, request.entityId))
        .for('update');
      if (!file || file.status !== 'generated')
        throw new ConflictError('errors.payrollOutputs.notWaiting');
      if (file.madeBy === session.actor.userId)
        throw new ConflictError('errors.payrollOutputs.makerCannotRelease');
      await trusted.tx
        .update(payrollBankFiles)
        .set({ status: 'released', releasedBy: session.actor.userId, releasedAt: new Date() })
        .where(eq(payrollBankFiles.id, file.id));
      const moved = await trusted.tx
        .update(payrollPayments)
        .set({ status: 'sent' })
        .where(and(eq(payrollPayments.bankFileId, file.id), eq(payrollPayments.status, 'prepared')))
        .returning({ id: payrollPayments.id });
      for (const p of moved)
        await trusted.tx.insert(payrollPaymentEvents).values({
          orgId: file.orgId,
          paymentId: p.id,
          status: 'sent',
          source: 'system',
          actorId: session.actor.userId,
        });
      await session.audit({
        action: 'payroll.bankfile.released',
        entityType: AUDIT.bankFile,
        entityId: file.id,
        metadata: {
          runId: file.runId,
          batch: file.batchNo,
          part: file.part,
          count: file.personCount,
          controlHash: file.controlHash,
        },
      });
    },
    onRejected: voidFile,
    onSentBack: voidFile,
    onWithdrawn: voidFile,
  });
}

async function voidFile({
  session,
  trusted,
  request,
  comment,
}: {
  session: ScopedSession;
  trusted: ScopedSession;
  request: { entityId: string };
  comment: string | null;
}) {
  const [file] = await trusted.tx
    .select()
    .from(payrollBankFiles)
    .where(eq(payrollBankFiles.id, request.entityId))
    .for('update');
  if (!file || file.status !== 'generated') return;
  await trusted.tx
    .update(payrollBankFiles)
    .set({ status: 'void', voidReason: comment ?? 'Not released.' })
    .where(eq(payrollBankFiles.id, file.id));
  const moved = await trusted.tx
    .update(payrollPayments)
    .set({ status: 'void' })
    .where(and(eq(payrollPayments.bankFileId, file.id), eq(payrollPayments.status, 'prepared')))
    .returning({ id: payrollPayments.id });
  for (const p of moved)
    await trusted.tx.insert(payrollPaymentEvents).values({
      orgId: file.orgId,
      paymentId: p.id,
      status: 'void',
      source: 'system',
      actorId: session.actor.userId,
    });
  await session.audit({
    action: 'payroll.bankfile.voided',
    entityType: AUDIT.bankFile,
    entityId: file.id,
    metadata: { runId: file.runId, batch: file.batchNo, part: file.part },
  });
}

void bankAccountsResource;
void getRun;

/** The run a bank file belongs to, for the inbox's link to a release waiting for its decision. Needs `payroll.bankfile.read`. */
export async function bankFileRun(
  s: ScopedSession,
  input: { fileId: string },
): Promise<{ runId: string }> {
  require_(s, 'payroll.bankfile.read');
  const file = await fileOf(s, input.fileId);
  return { runId: file.runId };
}
