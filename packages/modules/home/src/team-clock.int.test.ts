import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withScope, type Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import { addEmployeeLogin, createTeamFixture, ist, pinClocks, seedHomeForTest } from './testing';
import { loadTeam, navigationFor } from './index';

/*
 * The Team page follows the one instant it is given. Every part of it is computed from that instant:
 * the period whose verification it shows, the probations ending in its calendar, the day it says is
 * today. The server's other clocks (the period-close clock, the real date) are set far away here, so
 * a part that read its own clock would show the wrong period and miss the probation. The page is
 * read at two instants on either side of a period's last day and of a probation's end.
 *
 * The invented team's cycle runs from the 26th: the period 26 October to 25 November 2026 closes its
 * last day on the 25th, and the next period starts on the 26th.
 */

const gate = await databaseTestGate();
const ON_THE_LAST_DAY = ist('2026-11-25', '10:00');
const THE_DAY_AFTER = ist('2026-11-26', '10:00');
const FAR_AWAY = ist('2027-03-01', '10:00');

describe.skipIf(!gate.available)('the Team page follows the clock it is given (database)', () => {
  let t: SeededTestDatabase;
  let lead: Actor;
  let probationOf: string;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);
  const q = async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await t.client.pool.query(sql, params)).rows as R[];

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedHomeForTest(t);
    // The server's own clocks say it is March 2027: the page must not read them.
    pinClocks(() => FAR_AWAY);
    setPeriodCloseClockOverride(() => FAR_AWAY);
    const fx = await createTeamFixture(t.client.db, t.orgId, { prefix: 'HMT' });
    lead = await addEmployeeLogin(t, {
      name: fx.names.lead,
      personId: fx.persons.lead,
      roleKey: 'hiring_manager',
    });
    // One person of the lead's team has a probation that ends on the last day of the period.
    const [employment] = await q<{ id: string }>(
      `select id from employments where person_id = $1 limit 1`,
      [fx.persons.asha],
    );
    probationOf = employment!.id;
    await q(
      `insert into joining_probation_periods (org_id, employment_id, person_id, start_date, end_date, effective_from, source)
       values ($1, $2, $3, '2026-08-25', '2026-11-25', '2026-08-25', 'conversion')`,
      [t.orgId, employment!.id, fx.persons.asha],
    );
  }, 300_000);
  afterAll(() => {
    pinClocks(null);
    setPeriodCloseClockOverride(null);
    return t?.drop();
  });

  const probationEntries = (team: Awaited<ReturnType<typeof loadTeam>>) =>
    team.calendar.days.flatMap((day) => day.entries).filter((e) => e.kind === 'probation_end');

  it('on the last day of a period it shows that period, not yet ended, and the probation ending today', async () => {
    const team = await as(lead, (s) => loadTeam(s, { now: ON_THE_LAST_DAY }));
    expect(team.today).toBe('2026-11-25');
    expect(team.verification).toMatchObject({
      from: '2026-10-26',
      to: '2026-11-25',
      blocked: 'not_ended',
    });
    expect(probationEntries(team).map((e) => e.id)).toEqual([`probation:${probationOf}`]);
  });

  it('the next day it shows the next period, and the probation that ended is gone', async () => {
    const team = await as(lead, (s) => loadTeam(s, { now: THE_DAY_AFTER }));
    expect(team.today).toBe('2026-11-26');
    expect(team.verification).toMatchObject({ from: '2026-11-26', to: '2026-12-25' });
    expect(probationEntries(team)).toEqual([]);
  });

  it('reading the same day again gives the same page, whatever the clocks say', async () => {
    const again = await as(lead, (s) => loadTeam(s, { now: ON_THE_LAST_DAY }));
    expect(again.verification?.from).toBe('2026-10-26');
    expect(probationEntries(again)).toHaveLength(1);
  });

  it('the approvals count in the navigation is counted at the given instant too', async () => {
    // Nothing waits for the lead, so the count is 0 on both days: the call must accept the instant.
    const first = await as(lead, (s) => navigationFor(s, { now: ON_THE_LAST_DAY }));
    const second = await as(lead, (s) => navigationFor(s, { now: THE_DAY_AFTER }));
    expect([first.approvals, second.approvals]).toEqual([0, 0]);
    expect(first.entries).toEqual(second.entries);
  });

  describe('with a team in a second legal entity', () => {
    it('shows the period of the entity the viewer leads, not the first one in sight', async () => {
      // Two entities with the same cycle. HR sees the periods of both (and of the seeded ones); HR leads
      // a team in the one whose id sorts last, so the first period in the list is never HR's own.
      const a = await createTeamFixture(t.client.db, t.orgId, { prefix: 'HMA' });
      const b = await createTeamFixture(t.client.db, t.orgId, { prefix: 'HMB' });
      const mine = a.entityId > b.entityId ? a : b;
      const hr = await addEmployeeLogin(t, {
        name: 'Hema Demo-Reach',
        personId: mine.persons.lead,
        roleKey: 'hr_admin',
      });
      const team = await as(hr, (s) => loadTeam(s, { now: ON_THE_LAST_DAY }));
      expect(team.members.length).toBeGreaterThan(0);
      expect(team.verification).toMatchObject({ from: '2026-10-26', to: '2026-11-25' });
      const [period] = await q<{ legal_entity_id: string }>(
        `select legal_entity_id from period_close_periods where id = $1`,
        [team.verification!.periodId],
      );
      expect(period!.legal_entity_id).toBe(mine.entityId);
      expect(team.verification!.total).toBe(3);
    });
  });
});
