// Fails loudly when a tool is started with the wrong Node (for example by bypassing pnpm).
// The required major comes from .node-version, which is kept in sync with .npmrc and engines.node.
import { readFileSync } from 'node:fs';

const wanted = readFileSync(new URL('../.node-version', import.meta.url), 'utf8').trim();
const wantedMajor = wanted.split('.')[0];
const haveMajor = process.versions.node.split('.')[0];

if (wantedMajor !== haveMajor) {
  console.error(
    `\nSolarHR needs Node ${wanted} but this process runs Node ${process.versions.node}.\n` +
      `Run commands through pnpm (pnpm test, pnpm exec <tool>, pnpm node ...) so pnpm's managed Node is used.\n` +
      `See README.md, "Node".\n`,
  );
  process.exit(1);
}
