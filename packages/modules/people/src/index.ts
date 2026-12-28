import { registerDelegationPartyRule } from '@solarhr/core';
import { registerProfileChangeApproval } from './change-requests';
import { registerOvertimeClassApproval } from './overtime-class';
import { colleagueCondition } from './joiners';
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
export * from './overtime-class';
export * from './timeline';
export * from './completeness';
export * from './directory';
export {
  colleagueCondition,
  colleaguesAmong,
  isColleague,
  listNewJoiners,
  type NewJoiner,
} from './joiners';
export * from './documents';
export * from './joiner';
export * from './activity';
export * from './change-requests';
export * from './celebrations';
export * from './own-decision';
export * from './unique';
export * from './celebrations-logic';
export { employeeImportSpec, statutoryImportSpec } from './imports';
export type { EmployeeImportSummary, StatutoryImportSummary } from './imports';
export * from './validation';

/**
 * Declares the approval entities of this module with the engine, and tells it who is a colleague,
 * so that approvals are handed over (delegated) between colleagues only (idempotent).
 */
export function registerPeopleModule(): void {
  registerSealedApprovals();
  registerProfileChangeApproval();
  registerOvertimeClassApproval();
  registerDelegationPartyRule(colleagueCondition);
}

registerPeopleModule();
