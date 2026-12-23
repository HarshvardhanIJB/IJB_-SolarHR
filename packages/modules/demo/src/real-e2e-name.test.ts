import { describe, expect, it } from 'vitest';
import { realTestDatabaseName } from './real-e2e-name';

describe('real-site test database name', () => {
  it('accepts only a name that ends in _real', () => {
    expect(realTestDatabaseName('postgres://u:p@localhost:5433/solarhr_real')).toBe('solarhr_real');
    for (const url of [
      'postgres://u:p@localhost:5433/solarhr',
      'postgres://u:p@localhost:5433/solarhr_demo',
      'postgres://u:p@localhost:5433/real',
      'postgres://u:p@localhost:5433/solarhr_real_x',
      'postgres://u:p@localhost:5433/Solar_real',
    ])
      expect(() => realTestDatabaseName(url)).toThrow(/must end in _real/);
  });
});
