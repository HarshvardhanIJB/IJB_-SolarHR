import { describe, expect, it } from 'vitest';
import { HEALTH_QUEUE, handleHealthJob, packageName } from './index';

describe('@solarhr/worker', () => {
  it('loads', () => {
    expect(packageName).toBe('@solarhr/worker');
  });

  it('has a health job', () => {
    expect(HEALTH_QUEUE).toBe('health');
    expect(handleHealthJob()).toEqual({ ok: true });
  });
});
