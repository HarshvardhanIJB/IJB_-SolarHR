import { describe, expect, it } from 'vitest';
import {
  HIRING_LINKS,
  NAV_ENTRIES,
  NAV_GROUPS,
  PALETTE_LINKS,
  buildNavigation,
  canSearchPeople,
  entryVisible,
  holds,
  phoneBarIds,
  visibleEntryIds,
  visibleHiringLinks,
  visiblePaletteLinks,
  type NavAccess,
} from './navigation';

const access = (over: Partial<NavAccess> = {}): NavAccess => ({
  grants: [],
  hasReports: false,
  hasPerson: true,
  ...over,
});

describe('navigation from permissions', () => {
  it('gives a person with no grants only the entries every staff member has', () => {
    expect(visibleEntryIds(access())).toEqual([
      'home',
      'approvals',
      'my-assets',
      'my-letters',
      'company',
      'security',
      'my-access',
    ]);
  });

  it('shows the team only to people with reports, whatever else they hold', () => {
    const grants = [{ permission: 'attendance.record.read', scopeType: 'self' }];
    expect(visibleEntryIds(access({ grants }))).not.toContain('team');
    expect(visibleEntryIds(access({ grants, hasReports: true }))).toContain('team');
  });

  it('opens a team screen only for a grant wider than self', () => {
    const self = access({ grants: [{ permission: 'attendance.record.read', scopeType: 'self' }] });
    const team = access({ grants: [{ permission: 'attendance.record.read', scopeType: 'team' }] });
    expect(visibleEntryIds(self)).not.toContain('team-attendance');
    expect(visibleEntryIds(team)).toContain('team-attendance');
  });

  it('honours wildcards: the administrator sees every entry that needs no people or reports', () => {
    const admin = access({
      grants: [{ permission: '*', scopeType: 'all' }],
      hasReports: true,
      fillsTimesheet: true,
    });
    expect(visibleEntryIds(admin).length).toBe(NAV_ENTRIES.length);
  });

  it('keeps group order and drops empty groups', () => {
    const groups = buildNavigation(access());
    expect(groups.map((g) => g.id)).toEqual(['my_space', 'organisation', 'settings']);
    const order = groups.map((g) => NAV_GROUPS.indexOf(g.id));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('shows the timesheet only to someone the setting asks', () => {
    const grants = [{ permission: 'timesheets.week.submit', scopeType: 'self' }];
    expect(visibleEntryIds(access({ grants }))).not.toContain('my-timesheet');
    expect(visibleEntryIds(access({ grants, fillsTimesheet: true }))).toContain('my-timesheet');
  });

  it('hides "my record" for a login with no person', () => {
    expect(visibleEntryIds(access({ hasPerson: false }))).not.toContain('my-record');
  });

  it('matches grants by prefix wildcard', () => {
    expect(
      holds(
        access({ grants: [{ permission: 'leave.*', scopeType: 'all' }] }),
        'leave.balance.read',
      ),
    ).toBe(true);
    expect(
      holds(access({ grants: [{ permission: 'leave.*', scopeType: 'all' }] }), 'payroll.run.read'),
    ).toBe(false);
  });

  it('has unique entry ids and addresses and only known groups', () => {
    expect(new Set(NAV_ENTRIES.map((e) => e.id)).size).toBe(NAV_ENTRIES.length);
    expect(new Set(NAV_ENTRIES.map((e) => e.href)).size).toBe(NAV_ENTRIES.length);
    for (const entry of NAV_ENTRIES) expect(NAV_GROUPS).toContain(entry.group);
  });

  it('picks at most four phone-bar entries from what is shown, home and inbox first', () => {
    expect(phoneBarIds(['home', 'approvals', 'team', 'my-attendance', 'my-leave'])).toEqual([
      'home',
      'approvals',
      'team',
      'my-attendance',
    ]);
    expect(phoneBarIds(['home', 'approvals', 'my-attendance', 'company'])).toEqual([
      'home',
      'approvals',
      'my-attendance',
      'company',
    ]);
    expect(entryVisible(NAV_ENTRIES[0]!, access())).toBe(true);
  });
});

describe('navigation from ids', () => {
  it('groups the ids the server sent in registry order and drops empty groups', async () => {
    const { navigationFromIds } = await import('./navigation');
    const groups = navigationFromIds(['security', 'home', 'team', 'unknown']);
    expect(groups.map((g) => g.id)).toEqual(['my_space', 'team', 'settings']);
    expect(groups[0]!.entries.map((e) => e.id)).toEqual(['home']);
  });

  it('adds an extra entry when its id is named', async () => {
    const { navigationFromIds } = await import('./navigation');
    const extra = [
      { id: 'suggestions', group: 'settings' as const, href: '/staff/settings/suggestions' },
    ];
    expect(
      navigationFromIds(['home', 'suggestions'], extra)
        .at(-1)!
        .entries.map((e) => e.id),
    ).toEqual(['suggestions']);
    expect(navigationFromIds(['home'], extra).flatMap((g) => g.entries.map((e) => e.id))).toEqual([
      'home',
    ]);
  });
});

describe('"my record" and the directory follow what the record screen opens', () => {
  const grant = (permission: string, scopeType = 'all') => ({ permission, scopeType });
  const former = [
    grant('offboarding.exit.own', 'self'),
    grant('payroll.payslip.own', 'self'),
    grant('settlements.statement.own', 'self'),
  ];

  it('offers someone who has left their exit, payslips and statement, and no record or directory', () => {
    const shown = visibleEntryIds(access({ grants: former }));
    expect(shown).toEqual(
      expect.arrayContaining(['my-exit', 'my-payslips', 'home', 'company', 'security']),
    );
    expect(shown).not.toContain('my-record');
    expect(shown).not.toContain('directory');
  });

  it('offers "my record" to a grant that reads a person record, at the person’s own scope too', () => {
    expect(visibleEntryIds(access({ grants: [grant('people.profile.read', 'self')] }))).toContain(
      'my-record',
    );
    expect(
      visibleEntryIds(access({ grants: [grant('people.profile.basic.read', 'team')] })),
    ).toContain('my-record');
    expect(visibleEntryIds(access({ grants: [grant('people.*', 'all')] }))).toContain('my-record');
  });

  it('still needs a linked person for "my record"', () => {
    const grants = [grant('people.profile.read', 'self')];
    expect(visibleEntryIds(access({ grants, hasPerson: false }))).not.toContain('my-record');
  });

  it('lets a person search colleagues only with a grant that reads a person record', () => {
    expect(canSearchPeople({ grants: former })).toBe(false);
    expect(canSearchPeople({ grants: [grant('people.profile.read', 'self')] })).toBe(true);
    expect(canSearchPeople({ grants: [grant('people.profile.basic.read', 'team')] })).toBe(true);
    expect(canSearchPeople({ grants: [grant('*', 'all')] })).toBe(true);
  });
});

describe('the hiring screens offered', () => {
  const grant = (permission: string, scopeType = 'all') => ({ permission, scopeType });
  const ids = (...permissions: string[]) =>
    visibleHiringLinks({ grants: permissions.map((p) => grant(p)) });

  it('offers none to someone with no hiring permission', () => {
    expect(ids()).toEqual([]);
    expect(ids('payroll.run.read', 'people.profile.read')).toEqual([]);
  });

  it('offers each screen only with the permission that screen reads', () => {
    expect(
      ids('recruitment.requisition.read', 'recruitment.opening.read', 'recruitment.jd.read'),
    ).toEqual(['requisitions', 'openings', 'jd']);
    expect(ids('recruitment.source.read')).toEqual(['sources']);
    expect(ids('recruitment.pool.read')).toEqual(['pool']);
    expect(ids('recruitment.pipeline.settings')).toEqual(['settings']);
    expect(ids('recruitment.interview.settings')).toEqual(['interviewSettings']);
    expect(ids('recruitment.requisition.create')).toEqual(['newRequisition']);
  });

  it('honours wildcards, in the section’s order', () => {
    expect(ids('*')).toEqual(HIRING_LINKS.map((l) => l.id));
    expect(ids('recruitment.*')).toEqual(
      HIRING_LINKS.filter((l) => l.anyOf.every((p) => p.startsWith('recruitment.'))).map(
        (l) => l.id,
      ),
    );
  });

  it('asks of a screen what the sidebar asks of the same screen', () => {
    const pairs: [string, string][] = [
      ['requisitions', 'requisitions'],
      ['openings', 'openings'],
      ['candidates', 'candidates'],
      ['interviews', 'interviews'],
      ['myInterviews', 'my-interviews'],
      ['offers', 'offers'],
      ['onboarding', 'onboarding'],
    ];
    for (const [link, entry] of pairs) {
      const l = HIRING_LINKS.find((x) => x.id === link)!;
      const e = NAV_ENTRIES.find((x) => x.id === entry)!;
      expect([...l.anyOf], `${link} / ${entry}`).toEqual([...(e.anyOf ?? [])]);
    }
  });
});

describe('the palette commands offered', () => {
  const grant = (permission: string, scopeType = 'all') => ({ permission, scopeType });
  const ids = (...permissions: string[]) =>
    visiblePaletteLinks({ grants: permissions.map((p) => grant(p)) });

  it('offers none to someone with no grants', () => {
    expect(ids()).toEqual([]);
  });

  it('offers a screen below a sidebar entry only with that screen’s own permission', () => {
    // The Payroll entry needs payroll.run.read; the screens below it each need their own.
    expect(ids('payroll.run.read')).toEqual([]);
    expect(ids('payroll.group.read')).toEqual(['groups']);
    expect(ids('payroll.adjustment.read')).toEqual(['payroll-settings']);
    expect(ids('payroll.bankfile.read')).toEqual(['bank-layouts']);
    expect(ids('payroll.journal.read')).toEqual(['ledgers']);
    // The Compensation entry opens with either read; each screen needs its own.
    expect(ids('compensation.pay.read')).toEqual(['assignments']);
    expect(ids('compensation.structure.read')).toEqual(['structures']);
    expect(ids('compensation.policy.read')).toEqual(['policy']);
    // The Expenses entry opens with any of three; the verification and payment queues need theirs.
    expect(ids('expenses.spend.read')).toEqual(['expenses-settings']);
    expect(ids('expenses.claim.verify')).toEqual(['expenses-verify', 'expenses-settings']);
    expect(ids('statutory.calendar.read')).toEqual(['compliance-settings']);
    expect(ids('statutory.register.read')).toEqual(['compliance-registers']);
  });

  it('offers the claims of others only at a scope wider than one’s own', () => {
    const self = visiblePaletteLinks({ grants: [grant('expenses.claim.read', 'self')] });
    const team = visiblePaletteLinks({ grants: [grant('expenses.claim.read', 'team')] });
    expect(self).not.toContain('expenses-claims');
    expect(team).toContain('expenses-claims');
  });

  it('offers the organisation import only to a grant that covers the whole organisation', () => {
    const at = (scopeType: string) =>
      visiblePaletteLinks({ grants: [grant('org.import.read', scopeType)] });
    expect(at('entity')).not.toContain('import');
    expect(at('team')).not.toContain('import');
    expect(at('all')).toContain('import');
  });

  it('puts the hiring commands first, by the same rule as the tabs', () => {
    expect(ids('recruitment.jd.read', 'recruitment.source.read')).toEqual(['jd', 'sources']);
    expect(ids('recruitment.opening.read')).toEqual([]);
  });

  it('honours wildcards', () => {
    expect(ids('*')).toEqual([
      ...HIRING_LINKS.filter((l) => l.palette).map((l) => l.id),
      ...PALETTE_LINKS.map((l) => l.id),
    ]);
  });

  it('keeps the registries honest: each entry has a permission, a staff path and an id of its own', () => {
    const all = [...HIRING_LINKS, ...PALETTE_LINKS];
    expect(new Set(all.map((l) => l.id)).size).toBe(all.length);
    expect(new Set(all.map((l) => l.href)).size).toBe(all.length);
    for (const link of all) {
      expect(link.anyOf.length, link.id).toBeGreaterThan(0);
      expect(link.href.startsWith('/staff/'), link.id).toBe(true);
      for (const permission of link.anyOf)
        expect(permission, link.id).toMatch(/^[a-z_]+\.[a-z_.]+$/);
    }
    for (const link of PALETTE_LINKS) {
      expect(link.group, link.id).not.toBe('');
      expect(link.labelKey, link.id).not.toBe('');
    }
  });
});
