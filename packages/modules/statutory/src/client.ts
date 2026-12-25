/** Browser-safe exports of the statutory module: constants and pure rules, no database. */
export * from './constants';
export {
  inr,
  dayLabel,
  monthLabel,
  statusOf,
  financialYear,
  addMonths,
  monthBounds,
  HAS_FILING,
  REQUIRES,
  OBLIGATION_KINDS,
  FILING_KINDS,
  REGISTER_KINDS,
  type CalendarStatus,
  type ObligationKind,
  type FilingKind,
  type ProblemCode,
  type FileProblemCode,
  type RegisterKind,
} from './pure';
export * from './pure/muster';
