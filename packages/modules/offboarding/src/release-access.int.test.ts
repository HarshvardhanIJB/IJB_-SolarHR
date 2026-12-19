import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq } from '@solarhr/db/orm';
import {
  auditLog,
  exitCases,
  notificationDeliveries,
  payrollPayslips,
  personDetails,
  roleAssignments,
  roles,
  users,
} from '@solarhr/db';
import { loadActor, withScope, type Actor, type ScopedSession } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { simplePdf } from '@solarhr/module-joining';
import {
  listRunPayslips,
  myPayslips,
  openPayslip,
  saveOutputSettings,
} from '@solarhr/module-payroll-outputs';
import { recordPayment, runChecks } from '@solarhr/module-payroll-run';
import {
  addEmployeeLogin,
  as,
  at,
  lockAugust,
  lockSeptember,
  pinAllClocks,
  runOutputsSweep,
  seedSettlementsForTest,
  startStory,
  type Story,
} from '@solarhr/module-settlements/testing';
import { keepAccessForReleasedPay } from './access';
import { setOffboardingClockOverride } from './clock';
import { runOffboardingDaily } from './index';
import { FORMER_ROLE, FORMER_ROLE_GRANTS } from './permissions';
import { seedOffboardingForTest } from './testing';

/*
 * Held pay released after a leaver's access has ended. Dev's August pay was held; Dev left on
 * 31 August and the sign-in was closed on 11 September; the September run releases the pay, and its
 * payslip is ready on 28 September. The sign-in opens again for the setting's number of days from
 * that day (whatever pay date was typed), as the former employee and nothing more, the notice goes to
 * the personal email with no figure, and the daily job closes it. One still open is kept open to the
 * later of the two days. The exit itself is written straight into its table: the exit flow has its own
 * tests. Invented people.
 */

const gate = await databaseTestGate();
/** The day the payslip is ready. The pay date typed is three weeks earlier: the days never count from it. */
const READY_ON = '2026-09-28';
const PAID_ON = '2026-09-07';
const OWN_EMAIL = 'dev.own@example.test';

describe.skipIf(!gate.available)(
  'the sign-in of a leaver whose held pay is released (database)',
  { timeout: 300_000 },
  () => {
    let t: SeededTestDatabase;
    let store: TestObjectStore;
    let st: Story;
    let runId = '';
    let devUser = '';
    let caseId = '';
    const dev = () => st.team.fx.persons.dev;
    const db = () => t.client.db;
    const renderer = {
      fontCss: '',
      render: async () => Buffer.from(simplePdf('Test slip', ['An invented slip.'])),
    };
    const on = (date: string) => {
      pinAllClocks(at(date));
      setOffboardingClockOverride(() => at(date));
    };
    const sweep = () => runOutputsSweep(db(), { deps: { store: store.store, renderer } });
    /** Writes with the guards off, for a past the services cannot make in one test. */
    const rewrite = async (text: string, values: unknown[]) => {
      const client = await t.client.pool.connect();
      try {
        await client.query('begin');
        await client.query(`set local session_replication_role = replica`);
        const result = await client.query<{ id: string }>(text, values);
        await client.query('commit');
        return result.rows;
      } finally {
        client.release();
      }
    };
    const login = async () =>
      (await db().select().from(users).where(eq(users.id, devUser)))[0]!.status;
    const devOn = (date: string): Promise<Actor> =>
      loadActor(db(), { orgId: t.orgId, userId: devUser, on: date });
    const theCase = async () =>
      (await db().select().from(exitCases).where(eq(exitCases.id, caseId)))[0]!;
    const emails = () =>
      db()
        .select()
        .from(notificationDeliveries)
        .where(eq(notificationDeliveries.userId, devUser))
        .orderBy(desc(notificationDeliveries.createdAt));
    const reopenings = () =>
      db()
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.action, 'offboarding.exit.access_reopened'),
            eq(auditLog.entityId, caseId),
          ),
        );
    const slip = async () =>
      (
        await db()
          .select()
          .from(payrollPayslips)
          .where(and(eq(payrollPayslips.runId, runId), eq(payrollPayslips.personId, dev())))
      )[0]!;
    /** The slip waits to be drawn again, as if the run had only just been paid. */
    const slipAgain = () =>
      rewrite(
        `update payroll_payslips set status = 'queued', ready_at = null, notified_at = null
          where run_id = $1 and person_id = $2 returning id`,
        [runId, dev()],
      );
    const close = async () => {
      await rewrite(`update users set status = 'disabled' where id = $1 returning id`, [devUser]);
      await rewrite(
        `update exit_cases set access_state = 'disabled', access_until = '2026-09-10'
          where id = $1 returning id`,
        [caseId],
      );
    };

    beforeAll(async () => {
      t = await createSeededTestDatabase();
      store = await createTestObjectStore();
      await seedSettlementsForTest(t);
      await seedOffboardingForTest(t);
      st = await startStory(t, { prefix: 'REL' });
      devUser = (await addEmployeeLogin(t, { name: st.team.fx.names.dev, personId: dev() }))
        .userId!;
      await lockAugust(st);
      runId = await lockSeptember(st, {
        releaseHeld: true,
        beforeRun: async () => {
          await rewrite(
            `update employments set end_date = '2026-08-31' where person_id = $1 returning id`,
            [dev()],
          );
        },
      });
      // The exit as the daily job left it: staff role ended, former access given and run out, the
      // sign-in closed.
      await rewrite(
        `update role_assignments set effective_to = '2026-08-31' where user_id = $1 returning id`,
        [devUser],
      );
      await rewrite(`update users set status = 'disabled' where id = $1 returning id`, [devUser]);
      caseId = (
        await rewrite(
          `insert into exit_cases
             (org_id, person_id, employment_id, person_user_id, reason, origin, stage, raised_on,
              notice_start, proposed_last_day, approved_last_day, access_state, access_until,
              access_record, legal_entity_id, department_id)
           select e.org_id, e.person_id, e.id, $2, 'resignation', 'employee', 'left', '2026-07-01',
                  '2026-07-01', '2026-08-31', '2026-08-31', 'disabled', '2026-09-10',
                  '{"ended":[],"removed":[],"former":null,"disabled":true}'::jsonb, $3, $4
             from employments e where e.person_id = $1
           returning id`,
          [dev(), devUser, st.team.fx.entityId, st.team.fx.departmentId],
        )
      )[0]!.id;
      on(READY_ON);
    }, 900_000);

    afterAll(async () => {
      setOffboardingClockOverride(null);
      pinAllClocks(null);
      await store?.cleanup();
      await t?.drop();
    });

    it('warns the preparer while there is no personal email to tell them by', async () => {
      const warned = async () =>
        (await as(st, st.preparer, (s) => runChecks(s, { runId }))).checks.find(
          (c) => c.key === 'release_reaches_no_one',
        );
      await db().delete(personDetails).where(eq(personDetails.personId, dev()));
      const check = await warned();
      expect(check).toMatchObject({ severity: 'warning' });
      expect(check!.items.map((i) => i.personId)).toEqual([dev()]);
      await db()
        .insert(personDetails)
        .values({ orgId: t.orgId, personId: dev(), personalEmail: OWN_EMAIL });
      expect(await warned()).toBeUndefined();

      // Someone who still works here is not meant, sign-in and email or not.
      await db().delete(personDetails).where(eq(personDetails.personId, dev()));
      const ends = (date: string | null) =>
        rewrite(`update employments set end_date = $2 where person_id = $1 returning id`, [
          dev(),
          date,
        ]);
      await ends(null);
      expect(await warned()).toBeUndefined();
      await ends('2026-08-31');
      expect(await warned()).toBeDefined();
      await db()
        .insert(personDetails)
        .values({ orgId: t.orgId, personId: dev(), personalEmail: OWN_EMAIL });
    });

    it('opens for 14 days from the day the payslip is ready, as a former employee only, and says so by email with no figure', async () => {
      await as(st, st.verifier, (s) =>
        recordPayment(
          s,
          { runId, paidOn: PAID_ON, bankReference: 'REL-SEP-1' },
          { now: at(READY_ON) },
        ),
      );
      expect((await sweep()).failed).toBe(0);
      const row = await slip();
      expect(row).toMatchObject({ status: 'ready', releasedFromRunId: st.runs.aug });

      expect(await login()).toBe('active');
      expect(await theCase()).toMatchObject({ accessState: 'former', accessUntil: '2026-10-12' });
      // Exactly the former-employee role, until and including the last day.
      const last = await devOn('2026-10-12');
      expect(last.grants.map((g) => g.permission).sort()).toEqual([...FORMER_ROLE_GRANTS].sort());
      expect(new Set(last.grants.map((g) => g.roleKey))).toEqual(new Set([FORMER_ROLE]));
      expect((await devOn('2026-10-13')).grants).toEqual([]);

      // They read their own slip, and nothing of anybody else's.
      const own = <R>(work: (s: ScopedSession) => Promise<R>) => withScope(db(), last, work);
      expect((await own((s) => myPayslips(s))).map((p) => p.id)).toEqual([row.id]);
      expect((await own((s) => openPayslip(s, { slipId: row.id }))).releasedFrom).toBe(
        '2026-08-01',
      );
      await expect(own((s) => listRunPayslips(s, { runId }))).rejects.toThrow();
      const [other] = await db()
        .select()
        .from(payrollPayslips)
        .where(
          and(
            eq(payrollPayslips.runId, runId),
            eq(payrollPayslips.personId, st.team.fx.persons.asha),
          ),
        );
      await expect(own((s) => openPayslip(s, { slipId: other!.id }))).rejects.toThrow();

      // One email, to their own address: the day it ends, no amount.
      const sent = await emails();
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        channel: 'email',
        destination: OWN_EMAIL,
        eventKey: 'payroll.payslip.held_ready',
      });
      const words = `${sent[0]!.subject} ${sent[0]!.body}`;
      expect(words).toContain('waiting for you');
      expect(words.match(/\d+/g)).toEqual(['12', '2026']);
      // One act, naming the run that released the pay.
      const acts = await reopenings();
      expect(acts).toHaveLength(1);
      expect(acts[0]).toMatchObject({
        before: { accessState: 'disabled' },
        after: { accessState: 'former', accessUntil: '2026-10-12' },
        metadata: { runId },
      });
      // Nothing happens twice.
      await sweep();
      expect(await emails()).toHaveLength(1);
      expect(await reopenings()).toHaveLength(1);
    });

    it('closes by itself after the last day', async () => {
      await runOffboardingDaily(db(), { now: at('2026-10-12') });
      expect(await login()).toBe('active');
      await runOffboardingDaily(db(), { now: at('2026-10-13') });
      expect(await login()).toBe('disabled');
      expect(await theCase()).toMatchObject({ accessState: 'disabled' });
    });

    it('takes the number of days from the setting', async () => {
      await close();
      await as(st, st.preparer, (s) => saveOutputSettings(s, { releaseAccessDays: 3 }));
      await slipAgain();
      expect((await sweep()).failed).toBe(0);
      expect(await theCase()).toMatchObject({ accessState: 'former', accessUntil: '2026-10-01' });
      expect(await login()).toBe('active');
    });

    it('keeps an open sign-in open to the later of its own end and the new one', async () => {
      const extended = () =>
        db()
          .select()
          .from(auditLog)
          .where(
            and(
              eq(auditLog.action, 'offboarding.exit.access_extended'),
              eq(auditLog.entityId, caseId),
            ),
          );
      /** The first former access still running, until `end`, the only one they hold. */
      const openUntil = async (end: string) => {
        await db().delete(roleAssignments).where(eq(roleAssignments.userId, devUser));
        const [former] = await db()
          .select({ id: roles.id })
          .from(roles)
          .where(and(eq(roles.orgId, t.orgId), eq(roles.key, FORMER_ROLE)));
        await db().insert(roleAssignments).values({
          orgId: t.orgId,
          userId: devUser,
          roleId: former!.id,
          scopeType: 'all',
          effectiveFrom: '2026-09-01',
          effectiveTo: end,
        });
        await rewrite(`update users set status = 'active' where id = $1 returning id`, [devUser]);
        await rewrite(
          `update exit_cases set access_state = 'former', access_until = $2 where id = $1 returning id`,
          [caseId, end],
        );
        await slipAgain();
        expect((await sweep()).failed).toBe(0);
      };
      await as(st, st.preparer, (s) => saveOutputSettings(s, { releaseAccessDays: 14 }));
      const before = (await emails()).length;

      // One day left: kept open for the fourteen, on the same assignment, and told by email.
      await openUntil('2026-09-29');
      expect(await theCase()).toMatchObject({ accessState: 'former', accessUntil: '2026-10-12' });
      const held = await db()
        .select({ to: roleAssignments.effectiveTo })
        .from(roleAssignments)
        .where(eq(roleAssignments.userId, devUser));
      expect(held).toEqual([{ to: '2026-10-12' }]);
      expect(new Set((await devOn('2026-10-12')).grants.map((g) => g.roleKey))).toEqual(
        new Set([FORMER_ROLE]),
      );
      const sent = await emails();
      expect(sent).toHaveLength(before + 1);
      expect(sent[0]).toMatchObject({ destination: OWN_EMAIL });
      expect((await extended()).map((x) => [x.after, x.metadata])).toEqual([
        [{ accessState: 'former', accessUntil: '2026-10-12' }, expect.objectContaining({ runId })],
      ]);

      // Open longer than that already: their own end stands, and nothing is written.
      await openUntil('2026-12-31');
      expect(await theCase()).toMatchObject({ accessState: 'former', accessUntil: '2026-12-31' });
      expect((await devOn('2026-12-31')).grants.length).toBeGreaterThan(0);
      expect(await extended()).toHaveLength(1);
      expect(await emails()).toHaveLength(before + 1);

      // With no email the one already open is still kept open: they can sign in and see it.
      await db()
        .update(personDetails)
        .set({ personalEmail: null })
        .where(eq(personDetails.personId, dev()));
      await openUntil('2026-09-29');
      expect(await theCase()).toMatchObject({ accessState: 'former', accessUntil: '2026-10-12' });
      expect(await emails()).toHaveLength(before + 1);
    });

    it('stays closed with no email, after a death, with another role, and when somebody closed it by hand', async () => {
      const ask = () =>
        withScope(db(), st.preparer, (s) =>
          keepAccessForReleasedPay(s, { personId: dev(), runId, days: 14, mayOpen: true }),
        );
      const closed = async () => {
        expect(await login()).toBe('disabled');
        expect(await theCase()).toMatchObject({ accessState: 'disabled' });
      };
      const before = (await emails()).length;
      const acts = (await reopenings()).length;

      // Nobody to tell: nothing is opened.
      await close();
      await db()
        .update(personDetails)
        .set({ personalEmail: null })
        .where(eq(personDetails.personId, dev()));
      await slipAgain();
      expect((await sweep()).failed).toBe(0);
      await closed();

      await rewrite(`update exit_cases set reason = 'death' where id = $1 returning id`, [caseId]);
      expect(await ask()).toBeNull();
      await closed();
      await rewrite(`update exit_cases set reason = 'resignation' where id = $1 returning id`, [
        caseId,
      ]);

      // A role somebody left running would come back with the sign-in: refused.
      const [employee] = await db()
        .select({ id: roles.id })
        .from(roles)
        .where(and(eq(roles.orgId, t.orgId), eq(roles.key, 'employee')));
      const [running] = await db()
        .insert(roleAssignments)
        .values({
          orgId: t.orgId,
          userId: devUser,
          roleId: employee!.id,
          scopeType: 'all',
          effectiveFrom: '2026-09-01',
        })
        .returning({ id: roleAssignments.id });
      expect(await ask()).toBeNull();
      await closed();
      await db().delete(roleAssignments).where(eq(roleAssignments.id, running!.id));

      // Not the exit's doing (its record says so): whoever closed it opens it.
      const record = (disabled: boolean) =>
        rewrite(
          `update exit_cases set access_record = jsonb_set(access_record, '{disabled}', to_jsonb($2::boolean))
            where id = $1 returning id`,
          [caseId, disabled],
        );
      await record(false);
      expect(await ask()).toBeNull();
      await closed();
      await record(true);

      expect(await emails()).toHaveLength(before);
      expect(await reopenings()).toHaveLength(acts);
    });
  },
);
