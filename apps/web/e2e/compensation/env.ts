import { join } from 'node:path';

/** Saved sessions (written by setup.spec.ts, git-ignored). */
export const MAKER_STATE = join(import.meta.dirname, '.auth', 'maker.json');
/** A second HR administrator: the approver of what the maker proposes. */
export const APPROVER_STATE = join(import.meta.dirname, '.auth', 'approver.json');
export const MANAGER_STATE = join(import.meta.dirname, '.auth', 'manager.json');
