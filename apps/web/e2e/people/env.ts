import { join } from 'node:path';

/** Saved sessions (written by setup.spec.ts, git-ignored). */
export const HR_STATE = join(import.meta.dirname, '.auth', 'hr-admin.json');
export const EMPLOYEE_STATE = join(import.meta.dirname, '.auth', 'employee.json');
export const MANAGER_STATE = join(import.meta.dirname, '.auth', 'manager.json');
/** A second HR administrator: the approver of changes the first one makes. */
export const HR2_STATE = join(import.meta.dirname, '.auth', 'hr-approver.json');
