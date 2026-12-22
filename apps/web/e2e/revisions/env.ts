import { join } from 'node:path';

/** Saved sessions (written by setup.spec.ts, git-ignored with the other `.auth` folders). */
export const HR_STATE = join(import.meta.dirname, '.auth', 'hr.json');
/** A second HR administrator: approves what the first proposes. */
export const APPROVER_STATE = join(import.meta.dirname, '.auth', 'approver.json');
/** The head of projects, linked to seat POS-0011: proposes increments for the team (Neha, POS-0012). */
export const MANAGER_STATE = join(import.meta.dirname, '.auth', 'manager.json');
/** A login with no person record: its pay letters page is empty. */
export const EMPLOYEE_STATE = join(import.meta.dirname, '.auth', 'employee.json');

/** The seat of the invented employee the story revises (reports to the manager's seat). */
export const SEAT = 'POS-0012';
export const MANAGER_SEAT = 'POS-0011';

/** The cycle the setup opens. */
export const CYCLE_NAME = 'Annual increments';

/** Annual pay of the story, in paise (invented): base ₹7,00,000, revised to ₹7,50,000. */
export const BASE_PAY = '70000000';
export const REVISED_RUPEES = '750000';
/** The budget of the cycle in paise: ₹5,00,000. */
export const BUDGET = '50000000';
