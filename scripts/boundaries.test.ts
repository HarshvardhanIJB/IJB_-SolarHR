import { ESLint } from 'eslint';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const eslint = new ESLint({ cwd: root });

async function ruleIds(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: `${root}/${filePath}` });
  return (result?.messages ?? []).map((message) => message.ruleId ?? 'parse-error');
}

describe('package boundaries', () => {
  const forbidden = [
    "import { createDb } from '@solarhr/db';",
    "import '@solarhr/web';",
    "import { sql } from 'drizzle-orm';",
    "import pg from 'pg';",
    "import http from 'node:http';",
    "import { x } from '../../db/src/index';",
    "import { y } from '../../../apps/web/src/index';",
  ];

  for (const filePath of ['packages/rules/src/probe.ts', 'packages/payroll/src/probe.ts']) {
    for (const code of forbidden) {
      it(`${filePath} rejects: ${code}`, async () => {
        expect(await ruleIds(code, filePath)).toContain('no-restricted-imports');
      });
    }
  }

  it('allows the same import in a package that may use the database', async () => {
    expect(
      await ruleIds("import pg from 'pg';\nconsole.log(pg);", 'packages/db/src/probe.ts'),
    ).not.toContain('no-restricted-imports');
  });
});
