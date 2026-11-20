import { writeFileSync } from 'node:fs';
import { zonedMs } from '@solarhr/module-attendance/client';
import { ATTENDANCE_CLOCK_FILE } from './env';

/** Sets the server's attendance clock to an instant. */
export function setServerClock(iso: string): void {
  writeFileSync(ATTENDANCE_CLOCK_FILE, iso);
}

/** Sets the server's clock to a wall-clock time in India (the demo organisation's zone). */
export function setServerClockIst(date: string, hhmm: string): string {
  const iso = new Date(zonedMs(date, hhmm, 'Asia/Kolkata')).toISOString();
  setServerClock(iso);
  return iso;
}
