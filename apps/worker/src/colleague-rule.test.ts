import { describe, expect, it } from 'vitest';
import { hasDelegationPartyRule } from '@solarhr/core';
import { registerJobs } from './jobs';

/*
 * Approvals are handed over between colleagues only, and core applies that rule only once a module
 * has registered it (packages/core/src/approvals/delegations.ts; the people module does, when it is
 * loaded). The worker's jobs act on approvals for the system and for the people who asked for a
 * document, so the process must never start without the rule: loading its jobs, as `main.ts` does
 * through `runtime.ts`, has to leave it registered. The web application has the same guard beside its router
 * (apps/web/src/server/routers/role-less.int.test.ts).
 */
describe('worker start-up', () => {
  it('leaves the colleague rule for handing approvals over registered', () => {
    expect(typeof registerJobs).toBe('function');
    expect(hasDelegationPartyRule()).toBe(true);
  });
});
