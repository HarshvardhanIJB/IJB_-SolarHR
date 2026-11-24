import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { demoDatabaseMarker, orgs, rolePermissions } from '@solarhr/db';
import { count } from '@solarhr/db/orm';
import { resetEnvCache } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { grantDemoPermissions, prepareDemoOrg } from './release';

const gate = await databaseTestGate();
const packageDir = fileURLToPath(new URL('..', import.meta.url));

/** The release step with DEMO_MODE=true on a database that holds data and has no marker. */
describe.skipIf(!gate.available)('demo interlock: release step (database)', () => {
  let t: SeededTestDatabase;
  const saved = process.env['DEMO_MODE'];

  beforeAll(async () => {
    t = await createSeededTestDatabase();
  }, 120_000);
  afterAll(async () => {
    if (saved === undefined) delete process.env['DEMO_MODE'];
    else process.env['DEMO_MODE'] = saved;
    resetEnvCache();
    await t?.drop();
  });

  const snapshot = async () => {
    const db = t.client.db;
    const [roles] = await db.select({ n: count() }).from(rolePermissions);
    const [markers] = await db.select({ n: count() }).from(demoDatabaseMarker);
    const [org] = await db.select({ mfa: orgs.requireStaffMfa }).from(orgs);
    return { permissions: roles?.n, markers: markers?.n, mfa: org?.mfa };
  };

  const release = (extra: Record<string, string> = {}) =>
    spawnSync(process.execPath, ['--import', 'tsx', 'src/release-run.ts'], {
      cwd: packageDir,
      encoding: 'utf8',
      env: {
        ...process.env,
        DATABASE_URL: t.url,
        DEMO_MODE: 'true',
        NODE_ENV: 'development',
        ...extra,
      },
    });

  it('refuses loudly before changing anything, and a reset is refused too', async () => {
    const before = await snapshot();
    expect(before.mfa).toBe(true);
    for (const extra of [{}, { DEMO_RESET: 'true' }]) {
      const result = release(extra);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('STOPPED: refused by the demo lock');
      expect(result.stderr.trim().split('\n').at(-1)).toContain('Nothing was changed');
      expect(result.stdout).not.toContain('migrating');
      expect(await snapshot()).toEqual(before);
    }
    // The second factor is still on and no demo marker or demo permission rows exist.
    expect(before).toEqual({ permissions: expect.any(Number), markers: 0, mfa: true });
  });

  it('the demo helpers themselves refuse on an unmarked database', async () => {
    const before = await snapshot();
    await expect(grantDemoPermissions(t.client.db, t.orgId)).rejects.toThrow(/not marked/);
    await expect(prepareDemoOrg(t.client.db, t.orgId)).rejects.toThrow(/not marked/);
    expect(await snapshot()).toEqual(before);
  });
});
