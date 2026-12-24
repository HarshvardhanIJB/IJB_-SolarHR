import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { clockAt } from './release-on';

/* The clock of a release on a fixed day: the day itself, also in the processes the release starts. */

const clockOf = (day: string, script: string) =>
  spawnSync(process.execPath, ['-e', script], {
    encoding: 'utf8',
    env: { ...process.env, ...clockAt(day), NODE_ENV: 'development' },
  }).stdout.trim();

describe('the clock of a release on a fixed day', () => {
  // A day long gone and one still to come: neither depends on when the test runs.
  it.each(['2020-02-03', '2040-02-03'])('%s', (day) => {
    const own = 'console.log(new Date().toISOString())';
    expect(clockOf(day, own).slice(0, 13)).toBe(`${day}T06`);
    const started = `console.log(require('node:child_process').execFileSync(process.execPath, ['-p', 'new Date(Date.now()).toISOString()'], { encoding: 'utf8' }))`;
    expect(clockOf(day, started).slice(0, 13)).toBe(`${day}T06`);
  });
});
