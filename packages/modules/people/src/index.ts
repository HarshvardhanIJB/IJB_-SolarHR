import { registerSealedApprovals } from './sealed';

export * from './permissions';
export {
  accessTo,
  personCondition,
  requireFullPerson,
  requireVisiblePerson,
  today,
  type PersonAccess,
  type PersonRow,
  type RevealKind,
} from './scope';
export { loadSummaries, type PersonStatus, type PersonSummary } from './summary';
export * from './profile';
export * from './sealed';
export * from './payout';
export * from './statutory-ids';
export * from './employment';
export * from './timeline';
export * from './completeness';
export * from './directory';
export * from './documents';
export * from './joiner';
export * from './activity';
export { employeeImportSpec, statutoryImportSpec } from './imports';
export type { EmployeeImportSummary, StatutoryImportSummary } from './imports';
export * from './validation';

/** Declares the approval entities of this module with the engine (idempotent). */
export function registerPeopleModule(): void {
  registerSealedApprovals();
}

registerPeopleModule();
