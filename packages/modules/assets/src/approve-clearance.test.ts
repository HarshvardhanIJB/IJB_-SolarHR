import { AccessDeniedError, type ScopedSession } from '@solarhr/core';
import { describe, expect, it } from 'vitest';
import { approveClearance } from './clearance';

describe('approving a clearance', () => {
  it('refuses someone without the right before looking anything up', async () => {
    const s = {
      actor: { orgId: 'org', userId: 'user', grants: [] },
      get tx(): never {
        throw new Error('looked up a record');
      },
    } as unknown as ScopedSession;
    await expect(approveClearance(s, 'any-id')).rejects.toBeInstanceOf(AccessDeniedError);
  });
});
