import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/*
 * The module packages of the workspace that declare permissions or approval entities, found from
 * the folders themselves (not from the reference list), so a new module cannot be forgotten.
 * Tests only.
 */

/** Packages whose declarations another package's reference data supplies, and which one. */
export const SUPPLIED_ELSEWHERE: Readonly<Record<string, string>> = {
  // Structure (WP-10): its grants and workflows are in core's seed files.
  '@solarhr/module-org': '@solarhr/core',
  // Demo mode only (the suggestions box): never on a real site.
  '@solarhr/module-demo': 'demo mode only',
};

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(path);
  }
  return out;
}

export function declaringModules(root: string): string[] {
  const base = join(root, 'packages/modules');
  const found: string[] = [];
  for (const folder of readdirSync(base)) {
    const manifest = join(base, folder, 'package.json');
    const src = join(base, folder, 'src');
    if (!existsSync(manifest) || !existsSync(src)) continue;
    const declares = sources(src).some((file) =>
      /\b(definePermissions|defineApprovalEntity)\(/.test(readFileSync(file, 'utf8')),
    );
    if (!declares) continue;
    const { name } = JSON.parse(readFileSync(manifest, 'utf8')) as { name: string };
    found.push(name);
  }
  return found.sort();
}
