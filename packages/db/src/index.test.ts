import { describe, expect, it } from 'vitest';
import { createDb, packageName } from './index';

describe('@solarhr/db', () => {
  it('loads', () => {
    expect(packageName).toBe('@solarhr/db');
  });

  it('builds a client without connecting', async () => {
    const client = createDb('postgres://user:pass@localhost:1/none');
    expect(typeof client.ping).toBe('function');
    await client.close();
  });
});
