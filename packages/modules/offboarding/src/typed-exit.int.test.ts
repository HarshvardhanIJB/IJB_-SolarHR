import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from '@solarhr/db/orm';
import { auditLog, employmentDetails, employments, exitCases } from '@solarhr/db';
import {
  approveRequest,
  loadActor,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { issueHandover } from '@solarhr/module-assets';
import { demoAssetId, seedAssetsForTest } from '@solarhr/module-assets/testing';
import { proposeMovement } from '@solarhr/module-movements';
import { seedMovementsForTest } from '@solarhr/module-movements/testing';
import { moveSeat } from '@solarhr/module-org';
import { readProfile, updateEmploymentDetails } from '@solarhr/module-people';
import { seedSettlementsForTest } from '@solarhr/module-settlements/testing';
import {
  clearTypedExitDate,
  decideExit,
  raiseExit,
  requestChange,
  runOffboardingDaily,
} from './index';
import { addDays } from './pure/dates';
import { seedOffboardingForTest } from './testing';

/*
 * One truth for an exit date (review of WP-54): a case that ends an employment writes the typed
 * exit date on the job facts and takes it back when the exit is withdrawn; status, handovers and
 * moves follow it; nothing else changes it while the case stands; a typed date with no case can be
 * cleared, with a reason. And a seat move after an approved exit keeps the case on the live row.
 */

const gate = await databaseTestGate();
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const refusal = async (promise: PromiseLike<unknown>) => {
  try {
    await promise;
    return 'NOT REFUSED';
  } catch (error) {
    return (error as { code?: string }).code ?? (error as Error).message;
  }
};

describe.skipIf(!gate.available)(
  'the exit date belongs to the case (database)',
  { timeout: 180_000 },
  () => {
    let t: SeededTestDatabase;
    let store: TestObjectStore;
    let hrAdmin: Actor;
    let hrExec: Actor;
    const person = (code: string) => t.id(`person:${code}`);
    const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
      withScope(t.client.db, actor, work);

    const jobOf = async (code: string) =>
      (
        await t.client.db
          .select()
          .from(employments)
          .where(
            and(eq(employments.personId, person(code)), sql`continued_by_employment_id is null`),
          )
      )[0]!;
    const typed = async (code: string) => {
      const job = await jobOf(code);
      const [row] = await t.client.db
        .select()
        .from(employmentDetails)
        .where(eq(employmentDetails.employmentId, job.id));
      return { exitDate: row?.exitDate ?? null, exitReason: row?.exitReason ?? null };
    };
    /** A date typed on the job facts, as it could be before exit cases existed. */
    const typeDate = async (code: string, date: string) => {
      const job = await jobOf(code);
      await t.client.pool.query(
        `insert into employment_details (org_id, employment_id, date_of_joining, exit_date, exit_reason)
       values ($1, $2, '2024-04-01', $3, 'Typed by hand')
       on conflict (employment_id) do update set exit_date = excluded.exit_date, exit_reason = excluded.exit_reason`,
        [t.orgId, job.id, date],
      );
    };
    const status = async (code: string) => {
      const profile = await as(hrAdmin, (s) => readProfile(s, person(code)));
      return profile.summary.status;
    };
    const issueHelmet = (code: string) =>
      as(hrAdmin, (s) =>
        issueHandover(
          s,
          { personId: person(code), items: [{ typeId: demoAssetId('type:HELMET'), quantity: 1 }] },
          { store: store.store },
        ),
      );
    /** Raises an end of contract (HR executive) and approves it as whoever the engine asked. */
    const approvedExit = async (code: string, day: string) => {
      const { id } = await as(hrExec, (s) =>
        raiseExit(s, {
          personId: person(code),
          reason: 'end_of_contract',
          noticeStart: today,
          lastDay: day,
          release: 'none',
        }),
      );
      const [row] = await t.client.db.select().from(exitCases).where(eq(exitCases.id, id));
      const approver = await approverFor(row!.approvalRequestId!);
      await as(approver, (s) => decideExit(s, { caseId: id, action: 'approve' }));
      return id;
    };
    const approverFor = async (requestId: string): Promise<Actor> => {
      const { rows } = await t.client.pool.query<{ id: string }>(
        `select approver_id as id from approval_assignments
        where request_id = $1 and status = 'pending' limit 1`,
        [requestId],
      );
      return loadActor(t.client.db, { orgId: t.orgId, userId: rows[0]!.id });
    };

    beforeAll(async () => {
      t = await createSeededTestDatabase();
      store = await createTestObjectStore();
      await seedSettlementsForTest(t);
      await seedAssetsForTest(t);
      await seedMovementsForTest(t);
      await seedOffboardingForTest(t);
      hrAdmin = await t.actor('hradmin');
      hrExec = await t.actor('hrexec');
    }, 900_000);
    afterAll(async () => {
      await store?.cleanup();
      await t?.drop();
    });

    // The demo grades' notice is at most 90 days: a last day this far needs no release.
    const farDay = addDays(today, 120);

    it('writes the case’s day over a mistaken typed one, so status and handovers follow the case', async () => {
      await typeDate('POS-0007', addDays(today, -30));
      expect(await status('POS-0007')).toBe('exited');
      expect(await refusal(issueHelmet('POS-0007'))).toBe('errors.assets.hasLeft');
      await approvedExit('POS-0007', farDay);
      // A neutral marker, never the kind of exit: the employee export carries the column.
      expect(await typed('POS-0007')).toEqual({ exitDate: farDay, exitReason: 'Exit case' });
      expect(await status('POS-0007')).toBe('active');
      await expect(issueHelmet('POS-0007')).resolves.toBeDefined();
    });

    it('lets nothing but the case change the day while the case stands', async () => {
      const job = await jobOf('POS-0007');
      expect(
        await refusal(
          as(hrAdmin, (s) => updateEmploymentDetails(s, job.id, { exitDate: addDays(today, 3) })),
        ),
      ).toBe('errors.people.exitFromCase');
      expect(
        await refusal(
          as(hrAdmin, (s) =>
            clearTypedExitDate(s, { personId: person('POS-0007'), reason: 'Trying to clear it' }),
          ),
        ),
      ).toBe('errors.offboarding.exitFromCase');
      expect((await typed('POS-0007')).exitDate).toBe(farDay);
    });

    it('keeps the case on the live row through a seat move, and refuses a move after the day', async () => {
      const before = await jobOf('POS-0007');
      const vacant = '00000000-0000-4000-8000-00000000c001';
      await t.client.db.execute(
        sql`insert into positions (id, org_id, code) values (${vacant}, ${t.orgId}, 'OFF-MOVE')`,
      );
      await t.client.db.execute(sql`
      insert into position_versions (org_id, position_id, effective_from, status, title, department_id, grade_id, legal_entity_id)
      select d.org_id, ${vacant}, '2024-04-01', 'active', 'Quality Engineer', d.id, g.id, le.id
        from departments d, grades g, legal_entities le
       where d.org_id = ${t.orgId} and d.code = 'QA' and g.org_id = d.org_id and g.code = 'L5'
         and le.org_id = d.org_id and le.code = 'DHE'`);
      // After the last working day nothing moves them: the person has left by then.
      expect(
        await refusal(
          as(hrExec, (s) =>
            proposeMovement(s, {
              personId: person('POS-0007'),
              kind: 'transfer',
              effectiveOn: addDays(farDay, 1),
              toPositionId: vacant,
              reason: 'A move after the last day',
            }),
          ),
        ),
      ).toBe('errors.movements.hasLeft');
      // A move before it is a move like any other; the employment keeps its id and its end.
      await withScope(t.client.db, hrAdmin, (s) =>
        moveSeat(s, {
          employmentId: before.id,
          toPositionId: vacant,
          onDate: addDays(today, 1),
          reason: 'Moved while serving notice (invented)',
        }),
      );
      const live = await jobOf('POS-0007');
      expect(live).toMatchObject({ id: before.id, positionId: vacant, endDate: farDay });
      const [row] = await t.client.db
        .select()
        .from(exitCases)
        .where(eq(exitCases.employmentId, before.id));
      const closed = await t.client.db
        .select()
        .from(employments)
        .where(eq(employments.continuedByEmploymentId, before.id));
      expect(closed).toHaveLength(1);
      // The access job acts on the case's live row; the closed seat period is untouched.
      await runOffboardingDaily(t.client.db, {
        now: new Date(`${addDays(farDay, 1)}T12:00:00+05:30`),
      });
      const [after] = await t.client.db.select().from(exitCases).where(eq(exitCases.id, row!.id));
      expect(after!.stage).toBe('left');
      expect(
        await t.client.db
          .select()
          .from(employments)
          .where(eq(employments.continuedByEmploymentId, before.id)),
      ).toEqual(closed);
    });

    it('takes the day back when the exit is withdrawn', async () => {
      const id = await approvedExit('POS-0005', farDay);
      expect((await typed('POS-0005')).exitDate).toBe(farDay);
      const change = await as(hrExec, (s) =>
        requestChange(s, { caseId: id, kind: 'withdraw', reason: 'Contract renewed' }),
      );
      const { rows } = await t.client.pool.query<{ id: string }>(
        `select approval_request_id as id from exit_case_changes where id = $1`,
        [change.id],
      );
      const approver = await approverFor(rows[0]!.id);
      await as(approver, (s) => approveRequest(s, rows[0]!.id));
      expect(await typed('POS-0005')).toEqual({ exitDate: null, exitReason: null });
      expect(await status('POS-0005')).toBe('active');
    });

    it('clears a typed date with no case, for a holder of employment management, audited', async () => {
      await typeDate('POS-0009', addDays(today, -10));
      expect(await status('POS-0009')).toBe('exited');
      const employee = await t.actor('employee');
      expect(
        await refusal(
          as(employee, (s) =>
            clearTypedExitDate(s, { personId: person('POS-0009'), reason: 'Not mine to clear' }),
          ),
        ),
      ).toBe('errors.core.accessDenied');
      await as(hrAdmin, (s) =>
        clearTypedExitDate(s, {
          personId: person('POS-0009'),
          reason: 'Typed against the wrong person',
        }),
      );
      expect(await status('POS-0009')).toBe('active');
      const audit = await t.client.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'offboarding.typed_exit.cleared'));
      expect(audit).toHaveLength(1);
    });
  },
);
