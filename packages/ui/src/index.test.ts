import { describe, expect, it } from 'vitest';
import { packageName } from './index';

describe('@solarhr/ui', () => {
  it('loads', () => {
    expect(packageName).toBe('@solarhr/ui');
  });
});
