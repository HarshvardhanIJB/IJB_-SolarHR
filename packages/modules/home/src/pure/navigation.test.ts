import { describe, expect, it } from 'vitest';
import {
  NAV_ENTRIES,
  NAV_GROUPS,
  buildNavigation,
  entryVisible,
  holds,
  phoneBarIds,
  visibleEntryIds,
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
      'my-record',
      'my-assets',
      'company',
      'security',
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
    const admin = access({ grants: [{ permission: '*', scopeType: 'all' }], hasReports: true });
    expect(visibleEntryIds(admin).length).toBe(NAV_ENTRIES.length);
  });

  it('keeps group order and drops empty groups', () => {
    const groups = buildNavigation(access());
    expect(groups.map((g) => g.id)).toEqual(['my_space', 'organisation', 'settings']);
    const order = groups.map((g) => NAV_GROUPS.indexOf(g.id));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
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
