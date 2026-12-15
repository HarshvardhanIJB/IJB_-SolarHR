import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from '@solarhr/db/orm';
import { exitCases } from '@solarhr/db';
import { loadActor, withScope, type Actor, type ScopedSession } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { notThroughPayroll, requireFormerPaymentChecks } from '@solarhr/module-payroll-run';
import { seedSettlementsForTest } from '@solarhr/module-settlements/testing';
import { decideExit, raiseExit } from './index';
import { seedOffboardingForTest } from './testing';

/*
 * WP-39 (review of 14e48a4): a death known from the exit case is never paid through payroll after
 * exit, whatever became of its settlement (refused, never opened, cancelled). Offboarding registers
 * the check on payroll's registry; the reason is told only to whoever may read the case (or the
 * settlement). A case that no longer stands (withdrawn) says nothing.
 */

const gate = await databaseTestGate();
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

describe.skipIf(!gate.available)(
  'a death case in front of a payment after exit (database)',
  { timeout: 180_000 },
  () => {
    let t: SeededTestDatabase;
    let hrAdmin: Actor;
    let payroll: Actor;
    const person = (code: string) => t.id(`person:${code}`);
    const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
      withScope(t.client.db, actor, work);
    const asked = (actor: Actor, personId: string) =>
      as(actor, (s) => notThroughPayroll(s, [{ personId, employmentId: '' }]));
    const replica = async (sql: string, params: unknown[]) => {
      const client = await t.client.pool.connect();
      try {
        await client.query('begin');
        await client.query(`set local session_replication_role = replica`);
        await client.query(sql, params);
        await client.query('commit');
      } finally {
        client.release();
      }
    };

    beforeAll(async () => {
      t = await createSeededTestDatabase();
      await seedSettlementsForTest(t);
      await seedOffboardingForTest(t);
      hrAdmin = await t.actor('hradmin');
      payroll = await t.actor('payroll');
    }, 900_000);
    afterAll(async () => {
      await t?.drop();
    });

    it('is registered under its name beside settlements', () => {
      expect(() => requireFormerPaymentChecks(['settlements', 'offboarding'])).not.toThrow();
      expect(() => requireFormerPaymentChecks(['settlements', 'offboarding', 'absent'])).toThrow(
        /absent/,
      );
    });

    it('a death case stops it with its settlement cancelled or refused; told only to who may read it', async () => {
      const who = person('POS-0009');
      const { id } = await as(hrAdmin, (s) =>
        raiseExit(s, { personId: who, reason: 'death', noticeStart: today, lastDay: today }),
      );
      const [row] = await t.client.db.select().from(exitCases).where(eq(exitCases.id, id));
      const { rows } = await t.client.pool.query<{ id: string }>(
        `select approver_id as id from approval_assignments
        where request_id = $1 and status = 'pending' limit 1`,
        [row!.approvalRequestId],
      );
      const approver = await loadActor(t.client.db, { orgId: t.orgId, userId: rows[0]!.id });
      await as(approver, (s) => decideExit(s, { caseId: id, action: 'approve' }));
      expect((await asked(hrAdmin, who)).get(who)).toEqual({
        reason: 'not_through_payroll',
        told: true,
      });

      // Its settlement cancelled (as if cancelled later), then gone (as if refused): still a death.
      await replica(`update settlements set status = 'cancelled' where person_id = $1`, [who]);
      for (const step of ['cancelled', 'refused'] as const) {
        if (step === 'refused')
          await replica(`delete from settlements where person_id = $1`, [who]);
        expect((await asked(hrAdmin, who)).get(who)).toEqual({
          reason: 'not_through_payroll',
          told: true,
        });
        // Payroll may not read exit cases: stopped all the same, without the reason.
        expect((await asked(payroll, who)).get(who)).toEqual({
          reason: 'not_through_payroll',
          told: false,
        });
      }

      // A case that no longer stands says nothing.
      await replica(`update exit_cases set stage = 'withdrawn' where id = $1`, [id]);
      expect((await asked(hrAdmin, who)).has(who)).toBe(false);
    });
  },
);
