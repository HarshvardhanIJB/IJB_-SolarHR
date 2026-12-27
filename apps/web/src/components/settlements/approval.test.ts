import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/settlements.json';
import { approvalOf, confirmedInput } from './approval';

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

  it('is exactly what confirming the approval dialog sends; the other steps send the id', () => {
    for (const given of [view(3), view(0), view(3, 'waive')])
      expect(confirmedInput('approve', given)).toEqual(approvalOf(given).input);
    expect(confirmedInput('approve', view(3))).toEqual({ id: 'invented', recoverNoticeDays: 3 });
    for (const step of ['send', 'verify'] as const)
      expect(confirmedInput(step, view(3))).toEqual({ id: 'invented' });
    expect(en.actions.confirm.recoverText).toBeTruthy();
  });

  // The web tests have no browser to render and click the page in, so its source is read for the
  // wiring; the settlements browser chain drives the dialog itself.
  it('is what the page asks and sends through its confirmation', () => {
    const page = readFileSync(join(import.meta.dirname, 'settlement-page.tsx'), 'utf8');
    expect(page).toContain('stages[step].mutate(confirmedInput(step, view))');
    expect(page).toContain('t(approval.label, approval.values)');
    // Nothing approves beside it.
    expect(page).not.toMatch(/approve\.mutate\(/);
    // A change in the days closes what was asked.
    expect(page).toMatch(/const version = JSON\.stringify\(\[[^\]]*view\.noticeExtra/);
  });
});
