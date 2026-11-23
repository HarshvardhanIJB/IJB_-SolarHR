import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Workspace package name → folder, for the three places packages live. */
function workspacePackages(root: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const parent of ['apps', 'packages', 'packages/modules']) {
    const base = join(root, parent);
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      const manifest = join(base, entry.name, 'package.json');
      if (entry.isDirectory() && existsSync(manifest)) {
        const { name } = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string };
        if (name) found.set(name, join(base, entry.name));
      }
    }
  }
  return found;
}

/** The seed commands of the root `db:seed` script, in order, as [folder, node args]. */
export function seedSteps(root: string): { name: string; cwd: string; args: string[] }[] {
  const rootScripts = (
    JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    }
  ).scripts;
  const packages = workspacePackages(root);
  return (rootScripts['db:seed'] ?? '').split('&&').map((part) => {
    const name = /--filter\s+(\S+)\s+seed/.exec(part)?.[1];
    const cwd = name ? packages.get(name) : undefined;
    if (!name || !cwd) throw new Error(`Cannot read seed step: ${part.trim()}`);
    const script = (
      JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')) as {
        scripts?: Record<string, string>;
      }
    ).scripts?.['seed'];
    const match = /^tsx\s+(.+)$/.exec(script ?? '');
    if (!match?.[1]) throw new Error(`${name}: seed script is not "tsx <file>"`);
    return { name, cwd, args: ['--import', 'tsx', ...match[1].split(/\s+/)] };
  });
}
