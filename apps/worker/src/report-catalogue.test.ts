import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const imports = (path: string) =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('import '));

describe('the report catalogue', () => {
  it('is the same in the web app and the worker', () => {
    const worker = imports('./report-catalogue.ts');
    expect(worker.length).toBeGreaterThan(1);
    expect(worker).toEqual(imports('../../web/src/server/report-catalogue.ts'));
  });
});
