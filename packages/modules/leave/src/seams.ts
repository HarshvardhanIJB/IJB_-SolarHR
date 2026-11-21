import { registerHolidayProvider, registerLeaveProvider } from '@solarhr/module-attendance';
import { holidayProvider } from './holidays';
import { leaveProvider } from './requests';

/**
 * Registers this module with attendance: published holidays and approved leave then reach every
 * daily record. Idempotent (attendance keeps one provider of each kind); tests that reset attendance's
 * seams call it again.
 */
export function registerLeaveSeams(): void {
  registerHolidayProvider(holidayProvider);
  registerLeaveProvider(leaveProvider);
}
