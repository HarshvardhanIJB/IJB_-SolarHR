import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { REFERENCE_MODULES } from './reference-modules';
import { seedSteps } from './seed-steps';
import { declaringModules, SUPPLIED_ELSEWHERE } from './workspace-modules';

const root = fileURLToPath(new URL('../../../../', import.meta.url));

describe('reference modules', () => {
  it('lists every package of the demo seed, in the same order', () => {
    expect(REFERENCE_MODULES.map((m) => m.package)).toEqual(seedSteps(root).map((s) => s.name));
  });

  it('every module package with a seed exports ./reference, and each name is unique', () => {
    for (const step of seedSteps(root)) {
      if (step.name === '@solarhr/core') continue;
      const manifest = JSON.parse(readFileSync(join(step.cwd, 'package.json'), 'utf8')) as {
        exports?: Record<string, string>;
      };
      const target = manifest.exports?.['./reference'];
      expect(target, `${step.name} has no ./reference export`).toBeDefined();
      expect(existsSync(join(step.cwd, target!))).toBe(true);
    }
    const names = REFERENCE_MODULES.map((m) => m.reference.module);
    expect(new Set(names).size).toBe(names.length);
  });

  it('has every module of the workspace that declares permissions or approval entities', () => {
    const listed = new Set(REFERENCE_MODULES.map((m) => m.package));
    const declaring = declaringModules(root);
    expect(declaring.length).toBeGreaterThan(15);
    const missing = declaring.filter((name) => !listed.has(name) && !SUPPLIED_ELSEWHERE[name]);
    expect(missing).toEqual([]);
  });
});
