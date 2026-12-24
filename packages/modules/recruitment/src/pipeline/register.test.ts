import type { ScopedSession } from '@solarhr/core';
import { describe, expect, it, vi } from 'vitest';
import { runApplicationCreatedHooks, type ApplicationRow } from '../applications/hooks';
import { placeApplication } from './internal';
import { registerPipelineHooks } from './register';

vi.mock('./internal', () => ({ placeApplication: vi.fn() }));

describe('the pipeline hooks', () => {
  it('place a new application once, however often the module is registered', async () => {
    registerPipelineHooks();
    registerPipelineHooks();
    await runApplicationCreatedHooks(
      { actor: { orgId: 'org' }, tx: {} } as unknown as ScopedSession,
      { id: 'application', resumeDocumentId: null } as ApplicationRow,
    );
    expect(placeApplication).toHaveBeenCalledTimes(1);
  });
});
