import { describe, expect, it } from 'vitest';
import { packageName } from './index';

describe('@solarhr/payroll', () => {
  it('loads', () => {
    expect(packageName).toBe('@solarhr/payroll');
  });
});
