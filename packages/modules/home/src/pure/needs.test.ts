import { describe, expect, it } from 'vitest';
import { groupNeeds, isPast, isUrgent, orderNeeds, type NeedRow } from './needs';

const row = (over: Partial<NeedRow> & Pick<NeedRow, 'id' | 'kind'>): NeedRow => ({
  count: 1,
  href: '/x',
  ...over,
});

describe('what needs you today', () => {
  it('treats an overdue row or a sent-back request as urgent, nothing else', () => {
    expect(isUrgent(row({ id: 'a', kind: 'joining_task', overdue: true }))).toBe(true);
    expect(isUrgent(row({ id: 'b', kind: 'sent_back' }))).toBe(true);
    expect(isUrgent(row({ id: 'c', kind: 'approvals' }))).toBe(false);
    expect(isUrgent(row({ id: 'd', kind: 'acknowledgement', dueOn: '2020-01-01' }))).toBe(false);
  });

  it('puts urgent rows first, then orders by kind, then by the nearest date, then by id', () => {
    const rows = [
      row({ id: 'ack', kind: 'acknowledgement' }),
      row({ id: 'task-late', kind: 'joining_task', overdue: true, dueOn: '2026-11-20' }),
      row({ id: 'appr:b', kind: 'approvals' }),
      row({ id: 'appr:a', kind: 'approvals' }),
      row({ id: 'task-2', kind: 'joining_task', dueOn: '2026-12-02' }),
      row({ id: 'task-1', kind: 'joining_task', dueOn: '2026-12-01' }),
      row({ id: 'task-none', kind: 'joining_task' }),
      row({ id: 'back', kind: 'sent_back' }),
    ];
    expect(orderNeeds(rows).map((r) => r.id)).toEqual([
      'back',
      'task-late',
      'appr:a',
      'appr:b',
      'task-1',
      'task-2',
      'task-none',
      'ack',
    ]);
  });

  it('is stable: the same rows in any input order give the same order', () => {
    const rows = [
      row({ id: 'a', kind: 'approvals' }),
      row({ id: 'b', kind: 'approvals' }),
      row({ id: 'c', kind: 'onboarding' }),
    ];
    expect(orderNeeds([...rows].reverse())).toEqual(orderNeeds(rows));
  });

  it('groups into "now" and "today", drops empty rows and totals what is waiting', () => {
    const groups = groupNeeds([
      row({ id: 'a', kind: 'approvals', count: 3 }),
      row({ id: 'b', kind: 'sent_back' }),
      row({ id: 'c', kind: 'onboarding', count: 0 }),
      row({ id: 'd', kind: 'joining_task', count: 2, overdue: true }),
    ]);
    expect(groups.now.map((r) => r.id)).toEqual(['b', 'd']);
    expect(groups.today.map((r) => r.id)).toEqual(['a']);
    expect(groups.total).toBe(6);
  });

  it('compares dates by day, not by instant', () => {
    expect(isPast('2026-11-23T23:59:00Z', '2026-11-24')).toBe(true);
    expect(isPast('2026-11-24', '2026-11-24')).toBe(false);
    expect(isPast(null, '2026-11-24')).toBe(false);
  });
});
