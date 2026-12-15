import { join } from 'node:path';
import { zonedMs } from '@solarhr/module-attendance/client';
import { pinClockFile, restoreClockFile } from '../shared/clock-files';
import { ATTENDANCE_CLOCK_FILE } from './env';

/** Where the clock file's record is kept (the group's own git-ignored folder). */
const CLOCKS_DIR = join(import.meta.dirname, '.auth');

/** Sets the server's attendance clock to an instant (the first call remembers what the file held). */
export function setServerClock(iso: string): void {
  pinClockFile(ATTENDANCE_CLOCK_FILE, CLOCKS_DIR, iso);
}

/** Puts the attendance clock file back exactly as found (removed when there was none). */
export function restoreServerClock(): void {
  restoreClockFile(ATTENDANCE_CLOCK_FILE, CLOCKS_DIR);
}

/** Sets the server's clock to a wall-clock time in India (the demo organisation's zone). */
export function setServerClockIst(date: string, hhmm: string): string {
  const iso = new Date(zonedMs(date, hhmm, 'Asia/Kolkata')).toISOString();
  setServerClock(iso);
  return iso;
}
