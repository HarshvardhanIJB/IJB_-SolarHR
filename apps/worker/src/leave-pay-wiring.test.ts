import { describe, expect, it } from 'vitest';
import { listPayrollInputSources } from '@solarhr/module-payroll-run';
import { registerJobs } from './jobs';

/*
 * The worker computes pay runs, so loading its jobs (as `main.ts` does) has to leave the pay line of
 * leave paid instead of taken registered. The web application has the same check beside its router.
 */
describe('worker start-up', () => {
  it('registers the pay line of an encashment', () => {
    expect(typeof registerJobs).toBe('function');
    expect(listPayrollInputSources().map((source) => source.key)).toContain('leave');
  });
});
