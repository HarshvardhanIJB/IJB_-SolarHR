import { describe, expect, it } from 'vitest';
import { addDays, addMonths, daysBetween, instantInZone } from './dates';
import { matrixRow } from './matrix';
import { assignmentReminder, certificateReminder } from './reminders';
import { creditMonths, planAssignments, type Existing, type Member, type Rule } from './rules';
import { markAttempt } from './scoring';
import { assignmentState, certificateState, olderCertificate } from './states';

const rule = (over: Partial<Rule> = {}): Rule => ({
  id: 'r1',
  trainingId: 't1',
  gradeIds: [],
  departmentIds: [],
  positionIds: [],
  locationIds: [],
  legalEntityIds: [],
  joinersOnly: false,
  joinersFrom: '2026-09-01',
  dueDays: 30,
  joinerDueDays: 7,
  repeatMonths: null,
  effectiveFrom: '2026-09-01',
  effectiveTo: null,
  ...over,
});
const member = (over: Partial<Member> = {}): Member => ({
  personId: 'p1',
  positionId: 's1',
  gradeId: 'g1',
  departmentId: 'd1',
  locationId: 'l1',
  legalEntityId: 'e1',
  serviceStart: '2024-01-01',
  ...over,
});
const existing = (over: Partial<Existing> = {}): Existing => ({
  id: 'a1',
  personId: 'p1',
  trainingId: 't1',
  ruleId: 'r1',
  source: 'rule',
  cycle: 1,
  dueOn: '2026-10-01',
  completedOn: null,
  cancelledOn: null,
  ...over,
});
const plan = (input: Partial<Parameters<typeof planAssignments>[0]> = {}) =>
  planAssignments({
    members: [member()],
    employed: new Set(['p1']),
    rules: [rule()],
    existing: [],
    today: '2026-09-01',
    renewalLeadDays: 30,
    ...input,
  });

describe('a rule replaced from a later day', () => {
  const old = rule({ departmentIds: ['d1'], effectiveTo: '2027-08-31' });
  const next = rule({ id: 'r2', departmentIds: ['d1', 'd2'], effectiveFrom: '2027-09-01' });
  const moved = member({ departmentId: 'd2' });
  const asked = (ruleId: string, m: Member) =>
    plan({
      rules: [old, next],
      members: [m],
      existing: [existing({ ruleId })],
      today: '2027-08-11',
    });

  it('keeps the row of someone who moved into the new rule’s scope before it starts', () => {
    expect(asked('r2', moved)).toMatchObject({ cancel: [], repoint: [], create: [] });
  });

  it('still cancels when neither the rule in force nor the coming one asks it of them', () => {
    expect(asked('r2', member({ departmentId: 'd9' })).cancel).toEqual([{ id: 'a1', why: 'rule' }]);
  });
});

describe('how far back attendance counts', () => {
  const mine = rule({ repeatMonths: 12, departmentIds: ['d1'] });
  const others = rule({ id: 'r2', repeatMonths: 6, departmentIds: ['d2'] });
  const row = { trainingId: 't1', ruleId: 'r1' };

  it('takes the repeat of the rules that ask it of this person, not of every rule', () => {
    expect(creditMonths([mine, others], row, member(), '2026-09-01', 24)).toBe(12);
    expect(
      creditMonths([mine, others], row, member({ departmentId: 'd2' }), '2026-09-01', 24),
    ).toBe(6);
  });

  it('falls back to the setting where none of them repeats', () => {
    expect(creditMonths([others], row, member(), '2026-09-01', 24)).toBe(24);
  });
});

describe('dates', () => {
  it('adds days and months without drifting past a month’s end', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(daysBetween('2026-09-01', '2026-08-31')).toBe(-1);
  });
  it('reads a wall clock time in the organisation’s zone', () => {
    expect(instantInZone('2026-10-06T10:00', 'Asia/Kolkata').toISOString()).toBe(
      '2026-10-06T04:30:00.000Z',
    );
  });
});

describe('states', () => {
  const open = { dueOn: '2026-10-15', completedOn: null, cancelledOn: null };
  it('moves from assigned to due to overdue as days pass', () => {
    expect(assignmentState(open, '2026-09-30', 14)).toBe('assigned');
    expect(assignmentState(open, '2026-10-01', 14)).toBe('due');
    expect(assignmentState(open, '2026-10-15', 14)).toBe('due');
    expect(assignmentState(open, '2026-10-16', 14)).toBe('overdue');
    expect(assignmentState({ ...open, completedOn: '2026-10-20' }, '2026-11-01', 14)).toBe('done');
  });
  it('keeps a certificate valid through its last day', () => {
    expect(certificateState('2026-10-15', '2026-10-15', 30)).toBe('expiring');
    expect(certificateState('2026-10-15', '2026-10-16', 30)).toBe('expired');
    expect(certificateState('2027-10-15', '2026-10-16', 30)).toBe('valid');
    expect(certificateState(null, '2026-10-16', 30)).toBe('valid');
  });
});

describe('the assignment plan', () => {
  it('gives an existing person the days of the rule and a joiner the days from joining', () => {
    expect(plan().create).toEqual([
      {
        personId: 'p1',
        trainingId: 't1',
        ruleId: 'r1',
        cycle: 1,
        assignedOn: '2026-09-01',
        dueOn: '2026-10-01',
      },
    ]);
    // The job ran late: the joiner's date still runs from the joining day.
    const joiner = plan({
      members: [member({ serviceStart: '2026-10-12' })],
      today: '2026-10-15',
    });
    expect(joiner.create[0]).toMatchObject({ dueOn: '2026-10-19', assignedOn: '2026-10-15' });
  });
  it('matches every list that is filled, and joiners-only rules only joiners', () => {
    expect(plan({ rules: [rule({ gradeIds: ['g2'] })] }).create).toEqual([]);
    expect(plan({ rules: [rule({ gradeIds: ['g1'], locationIds: ['l2'] })] }).create).toEqual([]);
    expect(plan({ rules: [rule({ joinersOnly: true })] }).create).toEqual([]);
    expect(plan({ rules: [rule({ effectiveFrom: '2026-09-02' })] }).create).toEqual([]);
  });
  it('keeps its joiners when a joiners-only rule is changed', () => {
    const changed = rule({
      id: 'r2',
      joinersOnly: true,
      joinersFrom: '2026-09-01',
      effectiveFrom: '2026-11-01',
    });
    const joiner = member({ serviceStart: '2026-10-12' });
    const open = plan({
      members: [joiner],
      rules: [changed],
      existing: [existing()],
      today: '2026-11-01',
    });
    expect(open.cancel).toEqual([]);
    expect(open.repoint).toEqual([{ id: 'a1', ruleId: 'r2' }]);
  });
  it('makes one row when two rules ask, with the earlier date', () => {
    const made = plan({ rules: [rule(), rule({ id: 'r2', dueDays: 10 })] }).create;
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ ruleId: 'r2', dueOn: '2026-09-11' });
  });
  it('asks for nothing when run again on its own result', () => {
    const again = plan({ existing: [existing()] });
    expect(again).toEqual({ create: [], cancel: [], repoint: [] });
  });
  it('repeats a done training only when the next date comes within the lead', () => {
    const done = existing({ completedOn: '2026-09-10' });
    const repeating = [rule({ repeatMonths: 12 })];
    expect(plan({ rules: repeating, existing: [done], today: '2027-08-01' }).create).toEqual([]);
    expect(
      plan({ rules: repeating, existing: [done], today: '2027-08-11' }).create[0],
    ).toMatchObject({ cycle: 2, dueOn: '2027-09-10' });
    expect(plan({ existing: [done], today: '2030-01-01' }).create).toEqual([]);
  });
  it('cancels what no longer applies, never touches what is done', () => {
    expect(plan({ rules: [], existing: [existing()] }).cancel).toEqual([{ id: 'a1', why: 'rule' }]);
    expect(plan({ rules: [], existing: [existing({ source: 'manual' })] }).cancel).toEqual([]);
    expect(plan({ rules: [], existing: [existing({ completedOn: '2026-09-02' })] }).cancel).toEqual(
      [],
    );
  });
  it('leaves someone between two positions alone, and closes only for someone who left', () => {
    const rows = [existing(), existing({ id: 'a2', trainingId: 't2', source: 'manual' })];
    const between = plan({ members: [], existing: rows });
    expect(between).toEqual({ create: [], cancel: [], repoint: [] });
    expect(plan({ members: [], employed: new Set(), existing: rows }).cancel).toEqual([
      { id: 'a1', why: 'left' },
      { id: 'a2', why: 'left' },
    ]);
  });
  it('closes what an ended rule left open, with a seat or between two', () => {
    const ended = [rule({ effectiveTo: '2026-08-31' })];
    const closed = [{ id: 'a1', why: 'rule' }];
    expect(plan({ members: [], rules: ended, existing: [existing()] }).cancel).toEqual(closed);
    expect(plan({ rules: ended, existing: [existing()] }).cancel).toEqual(closed);
    // A retired training's rules are not passed in at all.
    expect(plan({ members: [], rules: [], existing: [existing()] }).cancel).toEqual(closed);
  });
  it('asks for no new round while an earlier one is open', () => {
    const rows = [existing(), existing({ id: 'a2', cycle: 2, completedOn: '2026-09-10' })];
    const made = plan({ rules: [rule({ repeatMonths: 12 })], existing: rows, today: '2027-08-11' });
    expect(made.create).toEqual([]);
  });
  it('leaves a closed row closed, and gives a new need a row and dates of its own', () => {
    const closed = existing({ cancelledOn: '2026-09-01', dueOn: '2026-09-30' });
    const fresh = { ruleId: 'r1', cycle: 2, assignedOn: '2027-09-01', dueOn: '2027-10-01' };
    const again = plan({ existing: [closed], today: '2027-09-01' });
    expect(again.create).toEqual([{ personId: 'p1', trainingId: 't1', ...fresh }]);
    // Nothing asks: a hand-made row that was closed stays closed.
    expect(plan({ rules: [], existing: [closed] }).create).toEqual([]);
    // Joined again since it was closed: the joiner's days, from the new joining day.
    const rejoined = plan({
      members: [member({ serviceStart: '2027-09-01' })],
      existing: [closed],
      today: '2027-09-01',
    });
    expect(rejoined.create[0]).toMatchObject({ cycle: 2, dueOn: '2027-09-08' });
  });
  it('does not ask for a renewal as already late when nobody was asked in time', () => {
    const rows = [
      existing({ completedOn: '2026-09-10' }),
      existing({ id: 'a2', cycle: 2, cancelledOn: '2027-08-20', dueOn: '2027-09-10' }),
    ];
    const late = plan({ rules: [rule({ repeatMonths: 12 })], existing: rows, today: '2028-03-01' });
    expect(late.create[0]).toMatchObject({ cycle: 3, dueOn: '2028-03-31' });
  });
  it('does not ask again for what was done once, though a later round was taken back', () => {
    const rows = [
      existing({ completedOn: '2026-09-10' }),
      existing({ id: 'a2', cycle: 2, source: 'manual', cancelledOn: '2027-01-01' }),
    ];
    expect(plan({ existing: rows, today: '2027-02-01' }).create).toEqual([]);
  });
});

describe('which certificate is current', () => {
  const current = { issuedOn: '2026-02-01', expiresOn: '2029-01-31' };
  it('is the one issued later, or running longer from the same day', () => {
    expect(olderCertificate({ issuedOn: '2022-02-01', expiresOn: '2025-01-31' }, current)).toBe(
      true,
    );
    expect(olderCertificate({ issuedOn: '2027-02-01', expiresOn: '2027-03-01' }, current)).toBe(
      false,
    );
    expect(olderCertificate({ issuedOn: '2026-02-01', expiresOn: '2028-01-31' }, current)).toBe(
      true,
    );
    expect(olderCertificate({ issuedOn: '2026-02-01', expiresOn: null }, current)).toBe(false);
  });
});

describe('reminders', () => {
  it('sends the tightest reached day count and claims every one passed', () => {
    const days = [60, 30, 7];
    expect(certificateReminder('2027-01-31', '2026-11-01', days)).toBeNull();
    expect(certificateReminder('2027-01-31', '2026-12-02', days)).toEqual({
      send: 60,
      claim: [60],
    });
    // A job that missed weeks sends one message, not three.
    expect(certificateReminder('2027-01-31', '2027-01-28', days)).toEqual({
      send: 7,
      claim: [60, 30, 7],
    });
    expect(certificateReminder('2027-01-31', '2027-02-01', days)).toMatchObject({ send: -1 });
  });
  it('chases an overdue training once per period', () => {
    expect(assignmentReminder('2026-10-20', '2026-10-01', 14, 7)).toBeNull();
    expect(assignmentReminder('2026-10-20', '2026-10-10', 14, 7)).toEqual({
      send: 14,
      claim: [14],
    });
    expect(assignmentReminder('2026-10-20', '2026-10-21', 14, 7)?.send).toBe(-1);
    expect(assignmentReminder('2026-10-20', '2026-10-27', 14, 7)?.send).toBe(-1);
    expect(assignmentReminder('2026-10-20', '2026-10-28', 14, 7)?.send).toBe(-8);
  });
});

describe('marking', () => {
  const keys = new Map([
    ['q1', ['o1']],
    ['q2', ['o1', 'o3']],
    ['q3', ['o2']],
  ]);
  it('takes a question only when exactly the right choices are made', () => {
    const marked = markAttempt(
      ['q1', 'q2', 'q3'],
      { q1: ['o1'], q2: ['o1'], q3: ['o2', 'o1'] },
      keys,
      34,
    );
    expect(marked).toEqual({ total: 3, correct: 1, scorePercent: 33, passed: false });
    expect(markAttempt(['q1', 'q2'], { q1: ['o1'], q2: ['o3', 'o1'] }, keys, 100).passed).toBe(
      true,
    );
    expect(markAttempt([], {}, keys, 1).passed).toBe(false);
  });
});

describe('the skill matrix', () => {
  it('marks a gap where the seat asks for more than is on record', () => {
    const cells = matrixRow(
      {
        personId: 'p1',
        positionId: 's1',
        levels: new Map([['k1', 1]]),
        certificates: new Set(),
      },
      [
        { id: 'k1', kind: 'skill' },
        { id: 'c1', kind: 'certification' },
      ],
      [
        { positionId: 's1', skillId: 'k1', certificationTypeId: null, minLevel: 2 },
        { positionId: 's1', skillId: null, certificationTypeId: 'c1', minLevel: null },
      ],
    );
    expect(cells).toEqual([
      { columnId: 'k1', level: 1, required: 2, gap: true },
      { columnId: 'c1', level: null, required: 1, gap: true },
    ]);
  });
});
