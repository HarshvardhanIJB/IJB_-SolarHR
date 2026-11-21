import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Saved sessions (written by setup.spec.ts, git-ignored). */
export const HR_STATE = join(import.meta.dirname, '.auth', 'hr.json');
export const EMPLOYEE_STATE = join(import.meta.dirname, '.auth', 'employee.json');
export const MANAGER_STATE = join(import.meta.dirname, '.auth', 'manager.json');

/**
 * File holding the instant the web server treats as "now" for attendance (the server reads it when
 * ATTENDANCE_TEST_CLOCK_FILE names it, outside production only). Browser tests move the clock by
 * writing here instead of waiting.
 */
export const ATTENDANCE_CLOCK_FILE =
  process.env.SOLARHR_E2E_ATTENDANCE_CLOCK ??
  join(tmpdir(), `solarhr-e2e-attendance-clock-${process.env.E2E_PORT ?? 3100}.txt`);

/** The time screens are shot at: Thursday 19 November 2026, 11:30 in India. */
export const SCREEN_NOW = '2026-11-19T06:00:00.000Z';
