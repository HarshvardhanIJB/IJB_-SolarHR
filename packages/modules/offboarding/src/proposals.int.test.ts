import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { approvalRequests, employmentDetails, employments, exitCases, people } from '@solarhr/db';
import { withScope, type Actor, type ScopedSession } from '@solarhr/core';
import { updateEmploymentDetails } from '@solarhr/module-people';
import { clearRuleBookCache } from '@solarhr/module-rules';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { dismissProposal, runOffboardingDaily } from './index';
import { addDays, birthdayAt, monthEnd } from './pure/dates';
import { seedOffboardingForTest } from './testing';

/*
 * The daily job's proposals (OFF-01): a fixed-term contract end and a retirement are proposed to HR
 * the pack's lead time ahead, once each, and never approved by themselves. The job reads the
 * contract end from the employment's details, whoever put it there (a conversion does, for someone who
 * came through joining), and the birth date from the person record. Invented people of the seeded
 * organisation.
 */

const gate = await databaseTestGate();
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const noon = (iso: string) => new Date(`${iso}T12:00:00+05:30`);

describe.skipIf(!gate.available)('exit proposals (database)', { timeout: 120_000 }, () => {
  let t: SeededTestDatabase;
  let hr: Actor;
  const person = (code: string) => t.id(`person:${code}`);
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, actor, work);
  const run = (on = today) => runOffboardingDaily(t.client.db, { now: noon(on) });
  const casesOf = (code: string) =>
    t.client.db
      .select()
      .from(exitCases)
      .where(eq(exitCases.personId, person(code)));

  /** HR records the person's contract as fixed-term, ending on `end`. Nobody here came through joining. */
  async function contract(code: string, end: string): Promise<void> {
    const [job] = await t.client.db
      .select({ id: employments.id })
      .from(employments)
      .where(eq(employments.personId, person(code)));
    await as(hr, (s) =>
      updateEmploymentDetails(s, job!.id, { employmentType: 'fixed_term', contractEndDate: end }),
    );
  }

  /** Changes one value of the seeded policy version, as an administrator's new value would. */
  async function policyValue(field: string, value: string): Promise<void> {
    const c = await t.client.pool.connect();
    try {
      await c.query('begin');
      await c.query(`set local session_replication_role = replica`);
      await c.query(
        `update rule_versions set "values" = jsonb_set("values", $2, to_jsonb($3::text))
          where org_id = $1 and pack_key = 'offboarding_policy'`,
        [t.orgId, `{${field},value}`, value],
      );
      await c.query('commit');
    } finally {
      c.release();
    }
    // A raw update moves no revision: drop the cached book.
    clearRuleBookCache(t.orgId);
  }

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedOffboardingForTest(t);
    hr = await t.actor('hradmin');
  }, 600_000);
  afterAll(() => t?.drop());

  it('proposes a contract end within the pack’s lead time, not one day beyond it', async () => {
    await contract('POS-0011', addDays(today, 60));
    await contract('POS-0012', addDays(today, 61));
    const result = await run();
    expect(result.proposed).toBe(1);
    const [proposed] = await casesOf('POS-0011');
    expect(proposed).toMatchObject({
      reason: 'end_of_contract',
      stage: 'proposed',
      origin: 'proposed',
      proposedLastDay: addDays(today, 60),
      approvedLastDay: null,
      approvalRequestId: null,
      settlementId: null,
    });
    expect(await casesOf('POS-0012')).toEqual([]);
  });

  it('is safe to run twice, and reads the lead time from the pack', async () => {
    expect((await run()).proposed).toBe(0);
    expect(await casesOf('POS-0011')).toHaveLength(1);
    await policyValue('proposal_lead_days', '75');
    expect((await run()).proposed).toBe(1);
    expect((await casesOf('POS-0012'))[0]).toMatchObject({ stage: 'proposed' });
    await policyValue('proposal_lead_days', '60');
  });

  it('never approves a proposal by itself, even once its date has passed', async () => {
    await run(addDays(today, 90));
    const [row] = await casesOf('POS-0011');
    expect(row).toMatchObject({
      stage: 'proposed',
      approvedLastDay: null,
      approvalRequestId: null,
    });
    const [job] = await t.client.db
      .select()
      .from(employments)
      .where(eq(employments.id, row!.employmentId));
    expect(job!.endDate).toBeNull();
    const requests = await t.client.db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, row!.id));
    expect(requests).toEqual([]);
  });

  it('does not bring back a dismissed proposal, and proposes a renewed contract’s new end', async () => {
    const [row] = await casesOf('POS-0011');
    await as(hr, (s) => dismissProposal(s, { caseId: row!.id, reason: 'Contract renewed' }));
    expect((await run()).proposed).toBe(0);
    expect(await casesOf('POS-0011')).toHaveLength(1);
    await contract('POS-0011', addDays(today, 45));
    expect((await run()).proposed).toBe(1);
    const stages = (await casesOf('POS-0011')).map((c) => [c.stage, c.proposedLastDay]).sort();
    expect(stages).toEqual([
      ['dismissed', addDays(today, 60)],
      ['proposed', addDays(today, 45)],
    ]);
  });

  it('a contract end goes with a fixed-term contract only, and never before the joining date', async () => {
    const [job] = await t.client.db
      .select({ id: employments.id })
      .from(employments)
      .where(eq(employments.personId, person('POS-0008')));
    const save = (values: Record<string, unknown>) =>
      as(hr, (s) => updateEmploymentDetails(s, job!.id, values));
    const kept = async () =>
      (
        await t.client.db
          .select({ end: employmentDetails.contractEndDate })
          .from(employmentDetails)
          .where(eq(employmentDetails.employmentId, job!.id))
      )[0]?.end ?? null;
    const end = addDays(today, 30);
    await expect(save({ employmentType: 'permanent', contractEndDate: end })).rejects.toMatchObject(
      { code: 'errors.people.contractEndFixedTerm' },
    );
    await expect(
      save({ employmentType: 'fixed_term', contractEndDate: '1999-01-01' }),
    ).rejects.toMatchObject({ code: 'errors.people.badRange' });
    await save({ employmentType: 'fixed_term', contractEndDate: end });
    expect(await kept()).toBe(end);
    // Made permanent: the old end goes, and nothing is proposed.
    await save({ employmentType: 'permanent' });
    expect(await kept()).toBeNull();
    expect((await run()).proposed).toBe(0);
    expect(await casesOf('POS-0008')).toEqual([]);
  });

  it('proposes a retirement at the pack’s age, at the end of that month, once', async () => {
    // Reaches 58 in twenty days; the pack retires at the end of that month.
    const birthday = addDays(today, 20);
    const born = `${Number(birthday.slice(0, 4)) - 58}${birthday.slice(4)}`;
    const [who] = await t.client.db
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.orgId, t.orgId), eq(people.id, person('POS-0009'))));
    await t.client.pool.query(
      `insert into person_details (org_id, person_id, date_of_birth) values ($1, $2, $3)
       on conflict (person_id) do update set date_of_birth = excluded.date_of_birth`,
      [t.orgId, who!.id, born],
    );
    expect((await run()).proposed).toBe(1);
    expect((await run()).proposed).toBe(0);
    const [row] = await casesOf('POS-0009');
    expect(row).toMatchObject({
      reason: 'retirement',
      stage: 'proposed',
      proposedLastDay: monthEnd(birthdayAt(born, 58)),
      approvalRequestId: null,
    });
  });
});
