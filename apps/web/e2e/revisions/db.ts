export {
  closeCompDb,
  employmentIdBySeat,
  linkLoginToSeat,
  orgTodayFromDb,
  personIdBySeat,
  query,
  resetCompensationData,
} from '../compensation/db';

/** The day after a date (YYYY-MM-DD), in plain calendar arithmetic. */
export function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
