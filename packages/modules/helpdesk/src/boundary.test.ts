import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * The restricted tables are reached from one place. Their schema is imported only by this package; the
 * only code here that touches them on the owner connection (which bypasses row-level security) is the
 * daily sweep, and its queue carries no payload.
 */

const root = join(import.meta.dirname, '../../../..');
const RESTRICTED = [
  'confidentialCases',
  'caseState',
  'caseParties',
  'caseEntries',
  'caseAttachments',
  'caseConflicts',
  'caseAccessGrants',
  'committeeChanges',
  'committeeMembers',
];
/** The same tables as raw SQL names: a query written by hand is as much a way in as the schema import. */
const RESTRICTED_SQL = [
  'confidential_cases',
  'case_state',
  'case_parties',
  'case_entries',
  'case_attachments',
  'case_conflicts',
  'case_access_grants',
  'committee_changes',
  'committee_members',
  'conf_readers_of',
  'conf_ping_readers',
  'conf_backup_objects',
];

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (
      ['node_modules', '.next', 'dist', 'coverage', 'migrations', '.claude', '.git'].includes(name)
    )
      continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (/\.(ts|tsx|mjs)$/.test(name)) out.push(path);
  }
  return out;
}

describe('restricted tables', () => {
  const files = [...sources(join(root, 'apps')), ...sources(join(root, 'packages'))];

  it('are imported only by the helpdesk package (and their own schema file)', () => {
    const offenders = files
      .map((file) => relative(root, file))
      .filter(
        (file) =>
          !file.startsWith('packages/modules/helpdesk/') &&
          // Its browser tests seat and remove their own people straight in the tables, as the owner.
          !file.startsWith('apps/web/e2e/helpdesk/') &&
          file !== 'packages/db/src/schema/helpdesk.ts',
      )
      .filter((file) => {
        const text = readFileSync(join(root, file), 'utf8');
        return [...RESTRICTED, ...RESTRICTED_SQL].some((name) =>
          new RegExp(`\\b${name}\\b`).test(text),
        );
      });
    expect(offenders).toEqual([]);
  });

  it('are touched on the owner connection by the sweep alone', () => {
    const text = readFileSync(join(root, 'packages/modules/helpdesk/src/confidential.ts'), 'utf8');
    const owners = [...text.matchAll(/export async function (\w+)\(\s*db: Database/g)].map(
      (m) => m[1],
    );
    expect(owners.sort()).toEqual(['escalateLateMatters', 'runConfidentialSweep']);
    // Nothing else in the package takes the database itself next to these tables.
    for (const file of readdirSync(join(root, 'packages/modules/helpdesk/src')).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'confidential.ts',
    )) {
      const other = readFileSync(join(root, 'packages/modules/helpdesk/src', file), 'utf8');
      expect(
        RESTRICTED.slice(0, 7).some((n) => new RegExp(`\\b${n}\\b`).test(other)),
        file,
      ).toBe(false);
    }
  });

  it('are swept by a job whose queue carries no data', () => {
    const job = readFileSync(join(root, 'apps/worker/src/helpdesk-jobs.ts'), 'utf8');
    expect(job).not.toMatch(/\.send\(|\.insert\(|data:/);
    expect(job).toContain('runConfidentialSweep');
  });
});
