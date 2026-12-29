import { join } from 'node:path';

/*
 * The automation browser tests. Saved sessions sit in the organisation tests' git-ignored `.auth`
 * folder; everything made carries the suffix, so the teardown finds it.
 */
const auth = (name: string) => join(import.meta.dirname, '..', 'org', '.auth', name);

export const AUTO_ADMIN_STATE = auth('auto-admin.json');
export const SUFFIX = 'Demo-Auto';
