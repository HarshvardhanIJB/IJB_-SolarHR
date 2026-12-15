import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccessDeniedError, NotFoundError, withScope, type Actor, type Grant } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { FORMER_ROLE_GRANTS } from '@solarhr/module-offboarding';
import { accessTo } from '@solarhr/module-people';
import {
  listAgencies,
  listCandidates,
  listInterviews,
  listJdTemplates,
  listOpenings,
  listRequisitions,
  searchPool,
} from '@solarhr/module-recruitment';
import { addEmployeeLogin, seedHomeForTest, ist, pinClocks } from './testing';
import { loadOrganisation, navigationFor } from './index';
import { HIRING_LINKS, visibleHiringLinks } from './pure';

/*
 * Database tests: a person is offered only what they may open. The links of the hiring section are
 * compared with the very reads the screens make (the permission each read needs, whoever holds it),
 * for people holding exactly one permission and for the seeded roles; the person record's own
 * decision decides whether a name can be followed; someone who has left is offered no record of
 * their own and no directory. Nothing here goes by a role's name.
 */

const gate = await databaseTestGate();
const NOW = ist('2026-11-06', '10:00');

/**
 * The read each screen of the hiring section makes first, and the permission that read needs. The two
 * settings screens are left out: the list behind the pipeline settings is shared with the board (it
 * also answers `recruitment.application.read`) and the one behind the interview settings with the
 * calendar, so those pages close themselves on the settings permission; the registry's rule for them
 * is held by the pure tests.
 */
const SCREENS: { link: string; permission: string; read: Parameters<typeof withScope>[2] }[] = [
  {
    link: 'requisitions',
    permission: 'recruitment.requisition.read',
    read: (s) => listRequisitions(s),
  },
  { link: 'openings', permission: 'recruitment.opening.read', read: (s) => listOpenings(s) },
  {
    link: 'candidates',
    permission: 'recruitment.application.read',
    read: (s) => listCandidates(s),
  },
  { link: 'pool', permission: 'recruitment.pool.read', read: (s) => searchPool(s) },
  { link: 'jd', permission: 'recruitment.jd.read', read: (s) => listJdTemplates(s) },
  { link: 'sources', permission: 'recruitment.source.read', read: (s) => listAgencies(s) },
  { link: 'interviews', permission: 'recruitment.interview.read', read: (s) => listInterviews(s) },
];

const grant = (permission: string, scopeType: Grant['scopeType'] = 'all'): Grant => ({
  permission,
  scopeType,
  scopeRef: null,
  departmentIds: [],
  roleKey: 'test',
});

describe.skipIf(!gate.available)(
  'links offered by what the screen itself allows (database)',
  () => {
    let t: SeededTestDatabase;
    let base: Actor;
    const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
      withScope(t.client.db, actor, work);
    const holding = (...permissions: string[]): Actor => ({
      ...base,
      grants: permissions.map((permission) => grant(permission)),
    });

    /** Whether a screen's own read answers: a refusal is the only thing that counts as "closed". */
    const opens = async (actor: Actor, read: (typeof SCREENS)[number]['read']) => {
      try {
        await as(actor, read);
        return true;
      } catch (error) {
        if (error instanceof AccessDeniedError || error instanceof NotFoundError) return false;
        throw error;
      }
    };

    beforeAll(async () => {
      t = await createSeededTestDatabase();
      await seedHomeForTest(t);
      pinClocks(() => NOW);
      base = await t.actor('hradmin');
    }, 300_000);
    afterAll(() => {
      pinClocks(null);
      return t?.drop();
    });

    describe('a person holding one permission', () => {
      for (const screen of SCREENS) {
        it(`holding ${screen.permission}: the ${screen.link} screen opens and only its link is offered`, async () => {
          const actor = holding(screen.permission);
          expect(await opens(actor, screen.read)).toBe(true);
          expect(visibleHiringLinks(actor)).toEqual([screen.link]);
          for (const other of SCREENS.filter((o) => o.link !== screen.link)) {
            expect(await opens(actor, other.read), `${screen.permission} → ${other.link}`).toBe(
              false,
            );
          }
        });
      }

      it('is offered no hiring screen without any hiring permission, and each screen refuses them', async () => {
        const actor = holding('leave.balance.read');
        expect(visibleHiringLinks(actor)).toEqual([]);
        for (const screen of SCREENS) expect(await opens(actor, screen.read)).toBe(false);
      });
    });

    describe('the seeded roles', () => {
      it('are offered each hiring screen exactly when that screen answers them', async () => {
        const lakshmi = await addEmployeeLogin(t, {
          name: 'Lakshmi Demo-Test',
          personId: t.id('person:POS-0007'),
        });
        const actors: [string, Actor][] = [
          ['hradmin', base],
          ['hrexec', await t.actor('hrexec')],
          ['payroll', await t.actor('payroll')],
          ['director', await t.actor('director')],
          ['manager', await t.actor('manager')],
          ['employee', lakshmi],
        ];
        for (const [label, actor] of actors) {
          const nav = await as(actor, (s) => navigationFor(s));
          for (const screen of SCREENS) {
            expect(nav.hiringLinks.includes(screen.link), `${label} → ${screen.link}`).toBe(
              await opens(actor, screen.read),
            );
          }
        }
      });
    });

    it('offers the new-requisition command only with the permission that creates one', () => {
      const link = HIRING_LINKS.find((l) => l.id === 'newRequisition')!;
      expect(link.tab).toBe(false);
      expect(visibleHiringLinks(holding('recruitment.requisition.read'))).not.toContain(link.id);
      expect(visibleHiringLinks(holding('recruitment.requisition.create'))).toContain(link.id);
    });

    describe('someone who has left', () => {
      it('is offered no record of their own and no directory, and is shown what the exit gives them', async () => {
        const lakshmi = await addEmployeeLogin(t, {
          name: 'Lakshmi Demo-Test',
          personId: t.id('person:POS-0007'),
        });
        const former: Actor = {
          ...lakshmi,
          grants: FORMER_ROLE_GRANTS.map((permission) => grant(permission, 'self')),
        };
        const nav = await as(former, (s) => navigationFor(s));
        expect(nav.entries).not.toContain('my-record');
        expect(nav.entries).not.toContain('directory');
        expect(nav.entries).toEqual(expect.arrayContaining(['my-exit', 'my-payslips']));
        expect(nav.hiringLinks).toEqual([]);
        // What they would have found behind "My record": the person record answers nothing to them.
        const own = await as(former, (s) => accessTo(s, t.id('person:POS-0007')));
        expect(own.level).toBeNull();
        const org = await as(former, (s) => loadOrganisation(s, { db: t.client.db, now: NOW }));
        expect(org.people).toEqual({ search: false, open: false });
      });

      it('while an employee keeps "My record", and searches colleagues without the directory', async () => {
        const lakshmi = await addEmployeeLogin(t, {
          name: 'Lakshmi Demo-Test',
          personId: t.id('person:POS-0007'),
        });
        const nav = await as(lakshmi, (s) => navigationFor(s));
        expect(nav.entries).toContain('my-record');
        expect(nav.entries).not.toContain('directory');
        const org = await as(lakshmi, (s) => loadOrganisation(s, { db: t.client.db, now: NOW }));
        expect(org.people).toEqual({ search: true, open: false });
        const hr = await as(base, (s) => loadOrganisation(s, { db: t.client.db, now: NOW }));
        expect(hr.people).toEqual({ search: true, open: true });
      });
    });

    describe('a name that leads to a person record', () => {
      it('opens for HR and not for someone who reads the register and holds only their own record', async () => {
        const person = t.id('person:POS-0007');
        expect((await as(base, (s) => accessTo(s, person))).level).toBe('full');
        // What IT support and office administration hold: the asset register, and their own record.
        const holder: Actor = {
          ...base,
          grants: [grant('assets.register.read'), grant('people.profile.read', 'self')],
        };
        expect((await as(holder, (s) => accessTo(s, person))).level).toBeNull();
      });
    });
  },
);
