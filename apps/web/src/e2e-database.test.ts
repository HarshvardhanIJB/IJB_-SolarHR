import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const E2E = fileURLToPath(new URL('../e2e', import.meta.url));

describe("the browser tests' database clients", () => {
  it('are test clients, which wait for a connection on a busy machine', () => {
    const short = readdirSync(E2E, { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.ts'))
      // The application's own client gives up after three seconds.
      .filter((name) => /\bcreateDb\(/.test(readFileSync(`${E2E}/${name}`, 'utf8')));
    expect(short).toEqual([]);
  });
});
