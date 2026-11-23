import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { seedSteps } from './seed-steps';

const root = fileURLToPath(new URL('../../../../', import.meta.url));

/**
 * The release step runs the seeds listed in the root `db:seed` script, one plain Node process each.
 * A package that joins that script with a different kind of seed command must fail here, not on a host.
 */
describe('release seed steps', () => {
  it('finds a folder and a `tsx <file>` seed script for every package in db:seed', () => {
    const steps = seedSteps(root);
    const listed = (
      JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
        scripts: Record<string, string>;
      }
    ).scripts['db:seed']!.split('&&').length;
    expect(steps).toHaveLength(listed);
    expect(steps[0]?.name).toBe('@solarhr/core');
    for (const step of steps) {
      expect(step.args.slice(0, 2)).toEqual(['--import', 'tsx']);
      expect(step.args[2]).toMatch(/^src\/.+\.ts$/);
    }
  });
});
