import { describe, expect, it } from 'vitest';
import { packageName } from './index';

describe('@solarhr/rules', () => {
  it('loads', () => {
    expect(packageName).toBe('@solarhr/rules');
  });
});
