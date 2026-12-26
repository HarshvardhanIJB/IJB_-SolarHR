import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  approvalWorkflows,
  onboardingTaxHeads,
  rolePermissions,
  roles,
  taxDeclarations,
  taxProofDecisions,
  taxProofs,
  taxRegimeReopens,
  taxWindows,
} from '@solarhr/db';
import {
  AccessDeniedError,
  approveRequest,
  getFieldCipher,
  getRequestDetail,
  systemActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import { createMemoryObjectStore } from '@solarhr/core/storage';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import { addEmployeeLogin } from '@solarhr/module-period-close/testing';
import { setPayrollRunClockOverride } from '@solarhr/module-payroll-run';
import {
  createCompStaff,
  createPayrollTeam,
  seedPayrollRunForTest,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import {
  decideProof,
  getDeclarationRecord,
  getMyTax,
  openProof,
  proposeWindow,
  requestProofUpload,
  requestReopen,
  saveDraft,
  submitDeclaration,
  taxHome,
  verificationQueue,
} from './index';
import { seedTaxDeclarations } from './seed';
import { seedOnboarding } from '@solarhr/module-onboarding/seed';
import { ONBOARDING_AFRESH, ONBOARDING_HEADS } from './constants';
import { rulesOnDate } from './declarations';
import { declarationSource } from './source';
import { uploadProofForTest, withoutIds } from './testing';
import type { DeclarationDataInput } from './data';

/*
 * Who reads what, at the service and at the database; a submitted version never edited by any path;
 * the regime lock and its reopening by two people; the dates approved by a second person; the
 * joiner's own window; and the joining declaration as the starting version of the joining year.
 * Asha declares; Lead is Asha's manager; the director and HR are not payroll; Bala is unrelated.
 */

const gate = await databaseTestGate();
const TZ = 'Asia/Kolkata';
const at = (date: string, hhmm = '10:00') => new Date(zonedMs(date, hhmm, TZ));
let clock = at('2026-05-11');
const pin = (on: boolean) => {
  const fn = on ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
};

const DATA: DeclarationDataInput = {
  claims: { investments: '12000000', donations: '500000' },
  rent: [
    {
      from: '2026-04-01',
      to: '2027-03-31',
      city: 'pune',
      monthlyRent: '1500000',
      landlordName: 'Demo Landlord',
      landlordPan: 'ABCPD1234E',
    },
  ],
};

describe.skipIf(!gate.available)('tax declarations: who reads what (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let preparer: Actor;
  let verifier: Actor;
  let admin: Actor;
  let hrExec: Actor;
  let asha: Actor;
  let bala: Actor;
  let proofId: string;
  let others: [string, Actor][];
  const store = createMemoryObjectStore();
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);
  const ashaId = () => team.fx.persons.asha;

  const approvalOf = async (entityType: string, entityId: string) =>
    (
      await db()
        .select()
        .from(approvalRequests)
        .where(
          and(eq(approvalRequests.entityType, entityType), eq(approvalRequests.entityId, entityId)),
        )
        .orderBy(desc(approvalRequests.createdAt))
    )[0]!;
  const approve = async (actor: Actor, entityType: string, entityId: string) => {
    const request = await approvalOf(entityType, entityId);
    return as(actor, (s) => approveRequest(s, request.id, { comment: null }, { now: clock }));
  };
  const errorOf = async (promise: PromiseLike<unknown>): Promise<string> => {
    try {
      await promise;
      return 'NOT REFUSED';
    } catch (error) {
      const e = error as { message: string; cause?: { message?: string } };
      return `${e.message} ${e.cause?.message ?? ''}`;
    }
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPayrollRunForTest(t);
    await seedTaxDeclarations(db(), t.orgId);
    registerLeaveSeams();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'TXA', joinerStart: '2026-08-10' });
    const staff = async (name: string, roleKey: string) =>
      (await createCompStaff(t, { name, roleKey })).actor();
    preparer = await staff('Prema Preparer Demo-Who', 'payroll');
    verifier = await staff('Vikram Verifier Demo-Who', 'payroll');
    admin = await t.actor('admin');
    hrExec = await staff('Hema Executive Demo-Who', 'hr_executive');
    const login = (key: 'asha' | 'bala') =>
      addEmployeeLogin(t, {
        name: team.fx.names[key],
        personId: team.fx.persons[key],
        roleKey: 'employee',
      });
    asha = await login('asha');
    bala = await login('bala');
    others = [
      ['manager', team.managers.lead],
      ['director', team.managers.director],
      ['HR admin', team.hr],
      ['HR executive', hrExec],
      ['unrelated employee', bala],
    ];
    const window = await as(preparer, (s) =>
      proposeWindow(s, {
        taxYear: '2026-27',
        declareOpens: '2026-04-01',
        declareCloses: '2026-05-31',
        proofOpens: '2026-04-01',
        proofCloses: '2027-01-31',
        verifiedOnlyFrom: '2027-01',
      }),
    );
    // The proposer cannot approve their own dates; the HR administrator does.
    const waiting = await approvalOf('tax.declaration_window', window.id);
    expect(await errorOf(as(preparer, (s) => approveRequest(s, waiting.id)))).not.toBe(
      'NOT REFUSED',
    );
    await approve(team.hr, 'tax.declaration_window', window.id);
    await as(asha, (s) => saveDraft(s, { taxYear: '2026-27', regime: 'old', data: DATA }));
    await as(asha, (s) => submitDeclaration(s, { taxYear: '2026-27' }));
    proofId = await uploadProofForTest(db(), asha, store, {
      taxYear: '2026-27',
      itemKey: 'investments',
    });
  }, 600_000);
  afterAll(async () => {
    pin(false);
    await t?.drop();
  });

  it('the employee reads their own, with the landlord’s PAN masked', async () => {
    const mine = await as(asha, (s) => getMyTax(s, { taxYear: '2026-27' }));
    expect(mine!.inForce!.data.claims).toEqual(DATA.claims);
    expect(mine!.inForce!.data.rent[0]!.landlordPanMasked).toBe('XXXXXX234E');
    expect(JSON.stringify(mine)).not.toContain('ABCPD1234E');
    const stored = await db().select().from(taxDeclarations);
    expect(JSON.stringify(stored.map((r) => r.dataEnc))).not.toContain('ABCPD1234E');
  });

  it('a payroll verifier reads what they verify; no one else does, through any service', async () => {
    const record = await as(verifier, (s) => getDeclarationRecord(s, { personId: ashaId() }));
    expect(record.inForce!.data.claims).toEqual(DATA.claims);
    expect(JSON.stringify(record)).not.toContain('ABCPD1234E');
    expect((await as(verifier, (s) => verificationQueue(s))).rows.map((r) => r.personId)).toEqual([
      ashaId(),
    ]);
    for (const [who, actor] of others) {
      const refusals = [
        errorOf(as(actor, (s) => getDeclarationRecord(s, { personId: ashaId() }))),
        errorOf(as(actor, (s) => verificationQueue(s))),
        errorOf(as(actor, (s) => openProof(s, { proofId }, { store }))),
        errorOf(
          as(actor, (s) =>
            decideProof(s, {
              personId: ashaId(),
              taxYear: '2026-27',
              versionNo: 1,
              itemKey: 'investments',
              proofIds: [proofId],
              outcome: 'accepted',
              amount: '1',
            }),
          ),
        ),
        errorOf(
          as(actor, (s) =>
            requestReopen(s, { personId: ashaId(), taxYear: '2026-27', reason: 'Not allowed.' }),
          ),
        ),
      ];
      for (const refusal of await Promise.all(refusals))
        expect(refusal, who).not.toBe('NOT REFUSED');
      expect((await as(actor, (s) => taxHome(s))).toVerify, who).toBeNull();
    }
    // Their own tax page shows only their own.
    const theirs = await as(bala, (s) => getMyTax(s, { taxYear: '2026-27' }));
    expect(theirs!.inForce).toBeNull();
    expect(theirs!.items).toEqual([]);
  });

  it('the database shows the rows to the person and a verifier only', async () => {
    const counts = (actor: Actor) =>
      as(actor, async (s) => ({
        declarations: (
          await s.tx.select().from(taxDeclarations).where(eq(taxDeclarations.personId, ashaId()))
        ).length,
        proofs: (await s.tx.select().from(taxProofs).where(eq(taxProofs.personId, ashaId())))
          .length,
      }));
    expect(await counts(asha)).toEqual({ declarations: 1, proofs: 1 });
    expect(await counts(verifier)).toEqual({ declarations: 1, proofs: 1 });
    // The administrator holds every right of the module (a question for the owner).
    expect(await counts(admin)).toEqual({ declarations: 1, proofs: 1 });
    for (const [who, actor] of others)
      expect(await counts(actor), who).toEqual({ declarations: 0, proofs: 0 });
    // Nobody but the person writes a declaration or a proof, even by hand.
    for (const actor of [verifier, team.hr, bala]) {
      expect(
        await errorOf(
          as(actor, (s) =>
            s.tx.insert(taxDeclarations).values({
              orgId: t.orgId,
              personId: ashaId(),
              taxYear: '2026-27',
              versionNo: 9,
            }),
          ),
        ),
      ).toContain('row-level security');
    }
  });

  it('reads only the settings withScope makes, and its functions are not public', async () => {
    const bodies = await db().execute<{ body: string }>(sql`
      select coalesce(qual, '') || ' ' || coalesce(with_check, '') as body
        from pg_policies where tablename like 'tax%'
      union all
      select pg_get_functiondef(p.oid) from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname like 'tax%'`);
    const read = bodies.rows.flatMap((r) =>
      [...r.body.matchAll(/current_setting\('([^']+)'/g)].map((found) => found[1]),
    );
    expect([...new Set(read)].sort()).toEqual(['app.org_id', 'app.user_id']);
    const functions = await db().execute<{
      name: string;
      open: boolean;
      definer: boolean;
      config: string[] | null;
    }>(sql`
      select p.proname as name, p.prosecdef as definer, p.proconfig as config,
             (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0))
               as open
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
         and p.proname in ('tax_pay_rows', 'tax_run_markers', 'tax_user_holds', 'tax_user_reaches',
           'tax_user_grants', 'tax_prepares_run_of', 'tax_row_own')`);
    expect(functions.rows).toHaveLength(7);
    for (const fn of functions.rows) {
      expect([fn.name, fn.open, fn.definer]).toEqual([fn.name, false, true]);
      expect(fn.config, fn.name).toContain('search_path=public, pg_temp');
    }
  });

  it('the pay functions answer by the caller’s own rights, and only for their organisation', async () => {
    const [role] = await db()
      .insert(roles)
      .values({ orgId: t.orgId, key: 'results_only', name: 'Results only' })
      .returning({ id: roles.id });
    await db()
      .insert(rolePermissions)
      .values({ orgId: t.orgId, roleId: role!.id, permission: 'payroll.result.read' });
    const reader = await (
      await createCompStaff(t, { name: 'Rhea Results Demo-Who', roleKey: 'results_only' })
    ).actor();
    const rows = (actor: Actor, org = t.orgId) =>
      as(actor, async (s) =>
        (
          await s.tx.execute<{ kind: string }>(
            sql`select kind from tax_pay_rows(${org}::uuid, ${ashaId()}::uuid, '2026-27')`,
          )
        ).rows.map((r) => r.kind),
      );
    const markers = (actor: Actor) =>
      as(actor, async (s) =>
        (
          await s.tx.execute<{ kind: string }>(
            sql`select kind from tax_run_markers(${t.orgId}::uuid, '2026-27', array[${ashaId()}::uuid])`,
          )
        ).rows.map((r) => r.kind),
      );
    // Seeing results is not enough for either.
    expect(await rows(reader)).toEqual([]);
    expect(await markers(reader)).toEqual([]);
    // Who prepares a final settlement gets the rows; the person their own; a verifier theirs to
    // verify (the preparer here is payroll, which is one too).
    const [settling] = await db()
      .insert(roles)
      .values({ orgId: t.orgId, key: 'settle_only', name: 'Settlements only' })
      .returning({ id: roles.id });
    await db().insert(rolePermissions).values({
      orgId: t.orgId,
      roleId: settling!.id,
      permission: 'settlements.settlement.prepare',
    });
    const settler = await (
      await createCompStaff(t, { name: 'Sana Settles Demo-Who', roleKey: 'settle_only' })
    ).actor();
    for (const actor of [preparer, settler, asha, verifier])
      expect((await rows(actor)).slice(0, 2)).toEqual(['allowed', 'version']);
    // A director reads runs: identifiers for staleness, no rows.
    expect(await rows(team.managers.director)).toEqual([]);
    expect(await markers(preparer)).toEqual(['version']);
    for (const actor of [team.managers.lead, bala]) {
      expect(await rows(actor)).toEqual([]);
      expect(await markers(actor)).toEqual([]);
    }
    expect(await rows(preparer, randomUUID())).toEqual([]);
  });

  it('a submitted version is never edited, by any path', async () => {
    const [row] = await db()
      .select()
      .from(taxDeclarations)
      .where(eq(taxDeclarations.status, 'submitted'));
    for (const actor of [asha, verifier, admin]) {
      const outcome = await errorOf(
        as(actor, (s) =>
          s.tx
            .update(taxDeclarations)
            .set({ regime: 'new' })
            .where(eq(taxDeclarations.id, row!.id))
            .returning(),
        ),
      );
      // The person and the administrator reach the row and the trigger stops them; others never do.
      if (actor === asha) expect(outcome).toContain('never changed');
    }
    // The owner connection, which bypasses row-level security, is stopped too.
    expect(
      await errorOf(
        db().update(taxDeclarations).set({ regime: 'new' }).where(eq(taxDeclarations.id, row!.id)),
      ),
    ).toContain('never changed');
    expect(
      await errorOf(db().delete(taxDeclarations).where(eq(taxDeclarations.id, row!.id))),
    ).toContain('never changed');
    const [after] = await db()
      .select()
      .from(taxDeclarations)
      .where(eq(taxDeclarations.id, row!.id));
    expect(after).toEqual(row);
    // A change is a new version.
    await as(asha, (s) =>
      saveDraft(s, {
        taxYear: '2026-27',
        regime: 'old',
        data: { ...DATA, claims: { investments: '13000000', donations: '500000' } },
      }),
    );
    await as(asha, (s) => submitDeclaration(s, { taxYear: '2026-27' }));
    const mine = await as(asha, (s) => getMyTax(s, { taxYear: '2026-27' }));
    expect(mine!.history.map((v) => v.versionNo)).toEqual([2, 1]);
    // The PAN shown masked was kept although the screen never sent it back.
    expect(mine!.inForce!.data.rent[0]!.landlordPanMasked).toBe('XXXXXX234E');
  });

  it('a decision is never edited, and nobody verifies their own', async () => {
    // A decision names the proofs the verifier saw; anything else is refused.
    expect(
      await errorOf(
        as(verifier, (s) =>
          decideProof(s, {
            personId: ashaId(),
            taxYear: '2026-27',
            versionNo: 2,
            itemKey: 'investments',
            proofIds: [randomUUID()],
            outcome: 'accepted',
            amount: '1',
          }),
        ),
      ),
    ).toContain('errors.tax.proofsChanged');
    await as(verifier, (s) =>
      decideProof(s, {
        personId: ashaId(),
        taxYear: '2026-27',
        versionNo: 2,
        itemKey: 'investments',
        proofIds: [proofId],
        outcome: 'accepted',
        amount: '10000000',
      }),
    );
    expect(await errorOf(db().update(taxProofDecisions).set({ outcome: 'rejected' }))).toContain(
      'never changed',
    );
    expect(await errorOf(db().delete(taxProofDecisions))).toContain('never changed');
    expect(
      await errorOf(
        as(verifier, (s) =>
          decideProof(s, {
            personId: ashaId(),
            taxYear: '2026-27',
            versionNo: 2,
            itemKey: 'investments',
            proofIds: [proofId],
            outcome: 'accepted',
            amount: '99999999',
          }),
        ),
      ),
    ).toContain('errors.tax.moreThanDeclared');
    // Payroll's own declaration: the service and the database both refuse.
    const own = await addEmployeeLogin(t, {
      name: team.fx.names.chetan,
      personId: team.fx.persons.chetan,
      roleKey: 'payroll',
    });
    expect(
      await errorOf(as(own, (s) => getDeclarationRecord(s, { personId: team.fx.persons.chetan }))),
    ).toContain('errors.tax.ownDeclaration');
    expect(
      await errorOf(
        db().insert(taxProofDecisions).values({
          orgId: t.orgId,
          personId: team.fx.persons.chetan,
          taxYear: '2026-27',
          itemKey: 'investments',
          decisionNo: 1,
          outcome: 'rejected',
          reason: 'Their own.',
          decidedBy: own.userId!,
        }),
      ),
    ).toContain('nobody verifies their own');
    // The audit trail names neither the item nor an amount.
    const audit = await db().execute<{ metadata: unknown }>(
      sql`select metadata from audit_log where org_id = ${t.orgId}::uuid and entity_type like 'tax.%'`,
    );
    const text = withoutIds(JSON.stringify(audit.rows));
    for (const word of ['investments', 'donations', '10000000', 'ABCPD1234E', 'Demo Landlord'])
      expect(text).not.toContain(word);
  });

  it('records no decision on a version that was replaced, and keeps a regime once chosen', async () => {
    expect(
      await errorOf(
        as(verifier, (s) =>
          decideProof(s, {
            personId: ashaId(),
            taxYear: '2026-27',
            versionNo: 1,
            itemKey: 'investments',
            proofIds: [proofId],
            outcome: 'accepted',
            amount: '1',
          }),
        ),
      ),
    ).toContain('errors.tax.newerVersion');
    // Submitting with no regime named keeps the choice: it cannot be undone that way.
    await as(asha, (s) =>
      saveDraft(s, {
        taxYear: '2026-27',
        regime: null,
        data: { ...DATA, claims: { investments: '13000000', donations: '500000' } },
      }),
    );
    await as(asha, (s) => submitDeclaration(s, { taxYear: '2026-27' }));
    const mine = await as(asha, (s) => getMyTax(s, { taxYear: '2026-27' }));
    expect(mine!.regime.inForce).toBe('old');
    expect(mine!.history[0]!.regime).toBe('old');
  });

  it('the database honours a disabled login and the entity a grant is for', async () => {
    const seen = (actor: Actor) =>
      as(actor, async (s) => ({
        rows: (
          await s.tx.select().from(taxDeclarations).where(eq(taxDeclarations.personId, ashaId()))
        ).length,
        pay: (
          await s.tx.execute(
            sql`select kind from tax_pay_rows(${t.orgId}::uuid, ${ashaId()}::uuid, '2026-27')`,
          )
        ).rows.length,
      }));
    const entity = async (where: 'theirs' | 'another') => {
      const found = await db().execute<{ code: string }>(
        where === 'theirs'
          ? sql`select code from legal_entities where id = ${team.fx.entityId}::uuid`
          : sql`select code from legal_entities
                 where org_id = ${t.orgId}::uuid and id <> ${team.fx.entityId}::uuid limit 1`,
      );
      return (
        await createCompStaff(t, {
          name: `Entity ${where} Demo-Who`,
          roleKey: 'payroll',
          scope: { entity: found.rows[0]!.code },
        })
      ).actor();
    };
    const near = await seen(await entity('theirs'));
    expect(near.rows).toBeGreaterThan(0);
    expect(near.pay).toBeGreaterThan(0);
    const far = await entity('another');
    expect(await seen(far)).toEqual({ rows: 0, pay: 0 });
    await db().execute(
      sql`update users set status = 'disabled' where id = ${verifier.userId!}::uuid`,
    );
    expect(await seen(verifier)).toEqual({ rows: 0, pay: 0 });
    await db().execute(
      sql`update users set status = 'active' where id = ${verifier.userId!}::uuid`,
    );
    expect((await seen(verifier)).pay).toBeGreaterThan(0);
  });

  it('after the window only payroll can reopen a locked regime, and a second person approves', async () => {
    clock = at('2026-07-06');
    const mine = () => as(asha, (s) => getMyTax(s, { taxYear: '2026-27' }));
    expect((await mine())!.declarationOpen).toBe(false);
    expect((await mine())!.regime.locked).toBe(true);
    const change = () =>
      as(asha, async (s) => {
        await saveDraft(s, {
          taxYear: '2026-27',
          regime: 'new',
          data: { ...DATA, claims: { investments: '13000000', donations: '500000' } },
        });
        return submitDeclaration(s, { taxYear: '2026-27' });
      });
    expect(await errorOf(change())).toContain('errors.tax.regimeLocked');
    // Bala has chosen nothing and nothing has been deducted: not locked, so nothing to reopen.
    expect(
      await errorOf(
        as(preparer, (s) =>
          requestReopen(s, {
            personId: team.fx.persons.bala,
            taxYear: '2026-27',
            reason: 'Asked by the employee.',
          }),
        ),
      ),
    ).toContain('errors.tax.notLocked');
    const reopen = await as(preparer, (s) =>
      requestReopen(s, {
        personId: ashaId(),
        taxYear: '2026-27',
        reason: 'Chosen by mistake, per the written request.',
      }),
    );
    // Waiting is not approved.
    expect(await errorOf(change())).toContain('errors.tax.regimeLocked');
    const request = await approvalOf('tax.regime_reopen', reopen.id);
    expect(await errorOf(as(preparer, (s) => approveRequest(s, request.id)))).not.toBe(
      'NOT REFUSED',
    );
    // Where no second payroll user can act it falls to the administrator, who sees the request
    // and its reason, and no amount.
    const [workflow] = await db()
      .select()
      .from(approvalWorkflows)
      .where(eq(approvalWorkflows.entityType, 'tax.regime_reopen'));
    expect(workflow!.fallbackRoleKey).toBe('admin');
    const shown = JSON.stringify(
      [
        await as(admin, (s) => getRequestDetail(s, request.id)),
        (await as(admin, (s) => verificationQueue(s))).reopens,
      ],
      (_key, value: unknown) => (typeof value === 'bigint' ? String(value) : value),
    );
    expect(shown).toContain('Chosen by mistake, per the written request.');
    for (const amount of ['13000000', '500000', '1500000'])
      expect(withoutIds(shown)).not.toContain(amount);
    // A decision written by hand is in the name of whoever writes it.
    expect(
      await errorOf(
        as(verifier, (s) =>
          s.tx
            .update(taxRegimeReopens)
            .set({ status: 'approved', decidedBy: admin.userId!, decidedAt: new Date() })
            .where(eq(taxRegimeReopens.id, reopen.id)),
        ),
      ),
    ).toContain('in the name of the user deciding it');
    await approve(verifier, 'tax.regime_reopen', reopen.id);
    expect((await mine())!.regime).toMatchObject({ locked: false, reopen: 'approved' });
    await change();
    expect((await mine())!.regime).toMatchObject({
      inForce: 'new',
      locked: true,
      reopen: 'none',
    });
    const [used] = await db()
      .select()
      .from(taxRegimeReopens)
      .where(eq(taxRegimeReopens.id, reopen.id));
    expect(used!.status).toBe('used');
    // Amounts stay as they were: the window is closed.
    expect(
      await errorOf(
        as(asha, async (s) => {
          await saveDraft(s, { taxYear: '2026-27', regime: 'new', data: { claims: {} } });
          return submitDeclaration(s, { taxYear: '2026-27' });
        }),
      ),
    ).toContain('errors.tax.windowClosed');
  });

  it('the dates cannot be changed by hand', async () => {
    const [active] = await db().select().from(taxWindows).where(eq(taxWindows.status, 'active'));
    expect(
      await errorOf(
        db()
          .update(taxWindows)
          .set({ verifiedOnlyFrom: '2026-12-01' })
          .where(eq(taxWindows.id, active!.id)),
      ),
    ).toContain('not edited');
    expect(
      await errorOf(
        as(preparer, (s) =>
          s.tx.insert(taxWindows).values({ ...active!, id: randomUUID(), taxYear: '2027-28' }),
        ),
      ),
    ).toContain('proposed first');
  });

  it('a joiner has a window of their own, from the joining date', async () => {
    clock = at('2026-08-20');
    // The fixture's joiner (10 August 2026).
    const joiner = team.fx.persons.chetan;
    const dev = await addEmployeeLogin(t, {
      name: team.fx.names.chetan,
      personId: joiner,
      roleKey: 'employee',
    });
    const mine = await as(dev, (s) => getMyTax(s, { taxYear: '2026-27' }));
    expect([mine!.declarationOpen, mine!.joinerUntil]).toEqual([true, '2026-09-09']);
    // The others' window is shut.
    expect((await as(asha, (s) => getMyTax(s, { taxYear: '2026-27' })))!.declarationOpen).toBe(
      false,
    );
    await as(dev, (s) => saveDraft(s, { taxYear: '2026-27', regime: 'new', data: { claims: {} } }));
    await as(dev, (s) => submitDeclaration(s, { taxYear: '2026-27' }));
    clock = at('2026-09-10');
    expect((await as(dev, (s) => getMyTax(s, { taxYear: '2026-27' })))!.declarationOpen).toBe(
      false,
    );
    expect(
      await errorOf(
        as(dev, (s) =>
          requestProofUpload(
            s,
            {
              taxYear: '2026-27',
              itemKey: 'investments',
              fileName: 'x.pdf',
              mediaType: 'application/pdf',
              sizeBytes: 10,
            },
            { store },
          ),
        ),
      ),
    ).toContain('errors.tax.noSuchItem');
  });

  it('every tax head onboarding starts with has a stated place, none dropped silently', async () => {
    await seedOnboarding(db(), t.orgId);
    const seeded = await db()
      .selectDistinct({ key: onboardingTaxHeads.key })
      .from(onboardingTaxHeads)
      .where(eq(onboardingTaxHeads.orgId, t.orgId));
    expect(seeded.length).toBeGreaterThan(0);
    // A head added to onboarding's seed fails here until the mapping says where it goes.
    expect(seeded.map((r) => r.key).filter((k) => !(k in ONBOARDING_HEADS))).toEqual([]);
    const rules = await withScope(db(), systemActor(t.orgId), (s) => rulesOnDate(s, '2026-05-01'));
    const places = [...rules!.heads.map((h) => h.key), 'self_occupied_interest', ONBOARDING_AFRESH];
    for (const target of Object.values(ONBOARDING_HEADS)) expect(places).toContain(target);
  });

  it('the joining declaration is the starting version of the joining year, not a second one', async () => {
    const head = await addEmployeeLogin(t, {
      name: team.fx.names.head,
      personId: team.fx.persons.head,
      roleKey: 'employee',
    });
    // Every head onboarding starts with, and one HR added themselves.
    const heads = await getFieldCipher().encrypt(
      JSON.stringify({
        savings: '9000000',
        medical_insurance: '1800000',
        housing_loan_interest: '10000000',
        education_loan_interest: '500000',
        pension_contribution: '700000',
        rent: '24000000',
        club_fees: '100000',
      }),
      { orgId: t.orgId, purpose: 'onboarding_tax.heads' },
    );
    const caseId = randomUUID();
    await db().transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.execute(sql`
        insert into onboarding_cases (id, org_id, application_id, offer_id, candidate_id, person_id,
          position_id, grade_id, department_id, joining_date, due_date, facts, status)
        values (${caseId}, ${t.orgId}, ${randomUUID()}, ${randomUUID()}, ${randomUUID()},
          ${team.fx.persons.head}, ${randomUUID()}, ${randomUUID()}, ${randomUUID()}, '2026-04-20',
          '2026-04-20', '{}'::jsonb, 'verified')`);
      await tx.execute(sql`
        insert into onboarding_tax (org_id, case_id, regime, regime_as_of, heads_enc,
          has_previous_employer)
        values (${t.orgId}, ${caseId}, 'old', '2026-04-20', ${heads}, false)`);
    });
    const mine = await as(head, (s) => getMyTax(s, { taxYear: '2026-27' }));
    expect(mine!.inForce).toMatchObject({ source: 'onboarding', versionNo: 0 });
    // Its head names become the pack's. What no head takes is not lost: the employee is told, and
    // the run is given it under its own name, so the calculation sheet warns of it.
    expect(mine!.inForce!.data.claims).toEqual({
      investments: '9000000',
      health_self: '1800000',
      education_loan_interest: '500000',
      nps_employee: '700000',
    });
    expect(mine!.inForce!.data.homeLoanInterest).toBe('10000000');
    expect(mine!.inForce!.data.rent).toEqual([]);
    expect(mine!.notCounted).toEqual([
      { key: 'rent', amount: '24000000' },
      { key: 'club_fees', amount: '100000' },
    ]);
    const given = await as(preparer, (s) =>
      declarationSource.declarationFor(s, {
        personId: team.fx.persons.head,
        taxYear: { start: '2026-04-01', end: '2027-03-31', label: '2026-27' },
        payDate: '2026-05-31',
      }),
    );
    if (!given || given === 'withheld') throw new Error(`no declaration: ${String(given)}`);
    expect(Object.keys(given.claims).sort()).toEqual([
      'club_fees',
      'education_loan_interest',
      'health_self',
      'investments',
      'nps_employee',
      'rent',
    ]);
    expect(mine!.regime.inForce).toBe('old');
    expect(mine!.history).toEqual([]);
    expect(
      await db()
        .select()
        .from(taxDeclarations)
        .where(eq(taxDeclarations.personId, team.fx.persons.head)),
    ).toEqual([]);
    expect(
      await errorOf(as(head, (s) => getDeclarationRecord(s, { personId: team.fx.persons.asha }))),
    ).toContain(new AccessDeniedError().message);
  });
});
