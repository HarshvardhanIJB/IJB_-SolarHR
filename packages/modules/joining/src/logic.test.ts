import { describe, expect, it } from 'vitest';
import {
  addMonthsClamped,
  blockingTasksOpen,
  checkExtension,
  conversionBlockers,
  extendedEnd,
  isTaskOverdue,
  nextTaskState,
  pickPlan,
  policyDueDate,
  probationEndFor,
  probationState,
  reminderLead,
  taskDueDate,
  taskProgress,
  welcomeIsOpen,
  withinUndoWindow,
  type ConversionInput,
} from './logic';

describe('due dates of tasks', () => {
  it('moves the joining date by the offset, before or after', () => {
    expect(taskDueDate('2030-03-01', -5)).toBe('2030-02-24');
    expect(taskDueDate('2030-03-01', 0)).toBe('2030-03-01');
    expect(taskDueDate('2030-03-01', 7)).toBe('2030-03-08');
  });
  it('counts leap days and month ends', () => {
    expect(taskDueDate('2028-03-01', -1)).toBe('2028-02-29');
    expect(taskDueDate('2030-03-01', -1)).toBe('2030-02-28');
    expect(taskDueDate('2030-12-31', 1)).toBe('2031-01-01');
  });
  it('lets only an open task move', () => {
    expect(nextTaskState('open', 'done')).toBe('done');
    expect(nextTaskState('open', 'not_needed')).toBe('not_needed');
    expect(nextTaskState('open', 'cancel')).toBe('cancelled');
    expect(nextTaskState('done', 'done')).toBeNull();
    expect(nextTaskState('cancelled', 'done')).toBeNull();
  });
  it('knows overdue, blocking and progress', () => {
    const tasks = [
      { status: 'open' as const, dueDate: '2030-02-20', blocksConversion: true },
      { status: 'open' as const, dueDate: '2030-03-01', blocksConversion: false },
      { status: 'done' as const, dueDate: '2030-02-01', blocksConversion: true },
      { status: 'not_needed' as const, dueDate: '2030-02-01', blocksConversion: true },
      { status: 'cancelled' as const, dueDate: '2030-02-01', blocksConversion: true },
    ];
    expect(isTaskOverdue(tasks[0]!, '2030-02-21')).toBe(true);
    expect(isTaskOverdue(tasks[0]!, '2030-02-20')).toBe(false);
    expect(isTaskOverdue(tasks[2]!, '2030-12-01')).toBe(false);
    expect(blockingTasksOpen(tasks)).toBe(1);
    expect(taskProgress(tasks)).toEqual({ done: 2, total: 4 });
  });
});

describe('due dates of policies', () => {
  it('is the joining date before joining and a number of days after it otherwise', () => {
    expect(policyDueDate('before_joining', null, '2030-03-01')).toBe('2030-03-01');
    expect(policyDueDate('after_joining', 15, '2030-03-01')).toBe('2030-03-16');
    expect(policyDueDate('after_joining', 30, '2030-01-31')).toBe('2030-03-02');
  });
});

describe('what stands in the way of a conversion', () => {
  const ready: ConversionInput = {
    caseVerified: true,
    joiningStatus: 'preparing',
    blockingTasksOpen: 0,
    beforeJoiningPoliciesUnsigned: 0,
    seatVacant: true,
    joiningDate: '2030-03-01',
    today: '2030-03-01',
    report: { recorded: true, signed: true, confirmed: true },
    conversionPending: false,
  };
  it('is empty when everything is in order, also on the joining day itself', () => {
    expect(conversionBlockers(ready)).toEqual([]);
  });
  it('lists each reason once, in the order a person would clear them', () => {
    const codes = conversionBlockers({
      ...ready,
      caseVerified: false,
      blockingTasksOpen: 2,
      beforeJoiningPoliciesUnsigned: 3,
      seatVacant: false,
      joiningDate: '2030-03-02',
      report: { recorded: false, signed: false, confirmed: false },
    });
    expect(codes.map((c) => c.code)).toEqual([
      'case_not_verified',
      'blocking_tasks_open',
      'policies_unsigned',
      'seat_not_vacant',
      'report_missing',
      'joining_in_future',
    ]);
    expect(codes[1]!.count).toBe(2);
    expect(codes[2]!.count).toBe(3);
  });
  it('asks for the signature and the confirmation of a recorded report', () => {
    expect(
      conversionBlockers({
        ...ready,
        report: { recorded: true, signed: false, confirmed: false },
      }).map((c) => c.code),
    ).toEqual(['report_unsigned', 'report_unconfirmed']);
  });
  it('refuses a second conversion and a joining that ended', () => {
    expect(conversionBlockers({ ...ready, joiningStatus: 'joined' })).toEqual([
      { code: 'already_converted' },
    ]);
    expect(conversionBlockers({ ...ready, joiningStatus: 'did_not_join' })).toEqual([
      { code: 'did_not_join' },
    ]);
    expect(conversionBlockers({ ...ready, conversionPending: true }).map((c) => c.code)).toEqual([
      'conversion_pending',
    ]);
  });
});

describe('probation dates', () => {
  it('ends the day before the month of the same date', () => {
    expect(probationEndFor('2030-01-01', 6)).toBe('2030-06-30');
    expect(probationEndFor('2030-01-15', 6)).toBe('2030-07-14');
    expect(probationEndFor('2030-03-01', 12)).toBe('2031-02-28');
  });
  it('clamps at month ends', () => {
    expect(addMonthsClamped('2030-01-31', 1)).toBe('2030-02-28');
    expect(addMonthsClamped('2030-08-31', 6)).toBe('2031-02-28');
    expect(probationEndFor('2030-01-31', 1)).toBe('2030-02-27');
  });
  it('handles the leap day', () => {
    expect(addMonthsClamped('2028-02-29', 12)).toBe('2029-02-28');
    expect(addMonthsClamped('2028-02-29', 48)).toBe('2032-02-29');
    expect(probationEndFor('2027-08-30', 6)).toBe('2028-02-28');
    expect(probationEndFor('2027-08-31', 6)).toBe('2028-02-28');
    expect(probationEndFor('2028-02-01', 1)).toBe('2028-02-29');
  });
  it('keeps an end on the last day of a month on the last day of the month it lands in', () => {
    expect(extendedEnd('2030-06-30', 3)).toBe('2030-09-30');
    expect(extendedEnd('2030-02-28', 1)).toBe('2030-03-31');
    expect(extendedEnd('2028-02-29', 1)).toBe('2028-03-31');
    expect(extendedEnd('2030-06-14', 3)).toBe('2030-09-14');
    expect(extendedEnd('2030-11-30', 3)).toBe('2031-02-28');
  });
  it('takes the limit of an extension from the settings', () => {
    // Started 1 January, six months to 30 June; the total may not pass the settings' maximum.
    expect(checkExtension('2030-01-01', '2030-06-30', 3, 9)).toEqual({
      ok: true,
      newEnd: '2030-09-30',
      latestEnd: '2030-09-30',
    });
    expect(checkExtension('2030-01-01', '2030-06-30', 4, 9).ok).toBe(false);
    expect(checkExtension('2030-01-01', '2030-06-30', 4, 12).ok).toBe(true);
    expect(checkExtension('2030-01-01', '2030-06-30', 1, 6).ok).toBe(false);
    expect(checkExtension('2030-01-01', '2030-06-30', 0, 12).ok).toBe(false);
    expect(checkExtension('2030-01-01', '2030-06-30', 1.5, 12).ok).toBe(false);
  });
  it('allows a second extension up to the same limit and not beyond', () => {
    const first = checkExtension('2030-01-01', '2030-06-30', 2, 9);
    expect(first.newEnd).toBe('2030-08-31');
    expect(checkExtension('2030-01-01', first.newEnd, 1, 9).ok).toBe(true);
    expect(checkExtension('2030-01-01', first.newEnd, 2, 9).ok).toBe(false);
  });
});

describe('where a probation stands', () => {
  const base = { endDate: '2030-06-30', dueSoonDays: 14, confirmed: false };
  it('moves through the states with the days left', () => {
    expect(probationState({ ...base, today: '2030-05-01' })).toBe('on_track');
    expect(probationState({ ...base, today: '2030-06-15' })).toBe('on_track');
    expect(probationState({ ...base, today: '2030-06-16' })).toBe('ending_soon');
    expect(probationState({ ...base, today: '2030-06-29' })).toBe('ending_soon');
    expect(probationState({ ...base, today: '2030-06-30' })).toBe('due');
    expect(probationState({ ...base, today: '2030-07-01' })).toBe('overdue');
  });
  it('is confirmed once confirmed, whatever the dates', () => {
    expect(probationState({ ...base, today: '2030-08-01', confirmed: true })).toBe('confirmed');
    expect(probationState({ ...base, today: '2030-08-01', notConfirmed: true })).toBe(
      'not_confirmed',
    );
  });
  it('sends the tightest reminder reached, once', () => {
    expect(reminderLead('2030-06-30', '2030-06-01', [14, 7, 1])).toBeNull();
    expect(reminderLead('2030-06-30', '2030-06-16', [14, 7, 1])).toBe(14);
    expect(reminderLead('2030-06-30', '2030-06-24', [14, 7, 1])).toBe(7);
    expect(reminderLead('2030-06-30', '2030-07-05', [14, 7, 1])).toBe(1);
  });
});

describe('the welcome plan and its window', () => {
  const plans = [
    { id: 'general', departmentId: null, locationKind: null, sortOrder: 1 },
    { id: 'site', departmentId: null, locationKind: 'project_site', sortOrder: 2 },
    { id: 'eng', departmentId: 'ENG', locationKind: null, sortOrder: 3 },
    { id: 'eng-site', departmentId: 'ENG', locationKind: 'project_site', sortOrder: 4 },
  ];
  it('picks the most specific plan that fits', () => {
    expect(pickPlan(plans, { departmentId: 'ENG', locationKind: 'project_site' })!.id).toBe(
      'eng-site',
    );
    expect(pickPlan(plans, { departmentId: 'ENG', locationKind: 'head_office' })!.id).toBe('eng');
    expect(pickPlan(plans, { departmentId: 'HR', locationKind: 'project_site' })!.id).toBe('site');
    expect(pickPlan(plans, { departmentId: 'HR', locationKind: 'branch' })!.id).toBe('general');
    expect(pickPlan([plans[2]!], { departmentId: 'HR', locationKind: null })).toBeNull();
  });
  it('shows the staff welcome for the number of days of the settings', () => {
    expect(welcomeIsOpen('2030-03-01', '2030-03-08', 7)).toBe(true);
    expect(welcomeIsOpen('2030-03-01', '2030-03-09', 7)).toBe(false);
    expect(welcomeIsOpen('2030-03-01', '2030-02-01', 7)).toBe(true);
  });
});

describe('the instant of a wall-clock time in the organisation zone', () => {
  it('reads India time as UTC plus five and a half hours', async () => {
    const { instantInZone } = await import('./logic');
    expect(instantInZone('2030-03-01', '09:30', 'Asia/Kolkata').toISOString()).toBe(
      '2030-03-01T04:00:00.000Z',
    );
    expect(instantInZone('2030-03-01', '00:15', 'Asia/Kolkata').toISOString()).toBe(
      '2030-02-28T18:45:00.000Z',
    );
  });
  it('follows daylight saving where the zone has it', async () => {
    const { instantInZone } = await import('./logic');
    expect(instantInZone('2030-01-15', '09:00', 'America/New_York').toISOString()).toBe(
      '2030-01-15T14:00:00.000Z',
    );
    expect(instantInZone('2030-07-15', '09:00', 'America/New_York').toISOString()).toBe(
      '2030-07-15T13:00:00.000Z',
    );
  });
});

describe('the window for undoing "did not join"', () => {
  // 2027-01-01 is a Friday; Saturday and Sunday off here.
  const weekend = (date: string) => ['2027-01-02', '2027-01-03'].includes(date);

  it('runs to the next working day, over the days off between', () => {
    for (const today of ['2027-01-01', '2027-01-03', '2027-01-04'])
      expect(withinUndoWindow('2027-01-01', today, weekend), today).toBe(true);
    expect(withinUndoWindow('2027-01-01', '2027-01-05', weekend)).toBe(false);
    expect(withinUndoWindow('2027-01-04', '2027-01-06', weekend)).toBe(false);
  });
});
