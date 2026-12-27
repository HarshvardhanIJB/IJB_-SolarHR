import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/settlements.json';
import { approvalOf } from './approval';

const view = (days: number, decision: string | null = null) => ({
  id: 'invented',
  noticeExtra: { days, decision },
});

describe('approving a settlement', () => {
  it('recovers the days found absent, and says so, unless they were waived or there are none', () => {
    expect(approvalOf(view(3))).toMatchObject({
      // The number shown goes with it: the server refuses if it is no longer the number.
      input: { id: 'invented', recoverNoticeDays: 3 },
      label: 'approveRecover',
      values: { days: 3 },
    });
    for (const none of [view(0), view(3, 'waive')])
      expect(approvalOf(none)).toMatchObject({ input: { id: 'invented' }, label: 'approve' });
    expect(approvalOf(view(0)).input).not.toHaveProperty('recoverNoticeDays');
    for (const label of ['approve', 'approveRecover'] as const)
      expect(en.actions[label]).toBeTruthy();
  });

  // The page cannot be clicked here (no browser in these tests), so its source is read. A change to
  // how it approves, a dialog in front of the button say, must keep both or the recovery is lost.
  it('is what the page approves with, whatever stands in front of the button', () => {
    const page = readFileSync(join(import.meta.dirname, 'settlement-page.tsx'), 'utf8');
    expect(page).toMatch(/mutate\([^;]*?approval\.input/);
    expect(page).toContain('t(approval.label, approval.values)');
    // Nothing approves with the bare id beside it.
    expect(page).not.toMatch(/approve\.mutate\(\{/);
    // Where the page asks first, a change in the days must close what was asked.
    if (page.includes('useAsk')) expect(page).toMatch(/JSON\.stringify\(\[[^\]]*view\.noticeExtra/);
  });
});
