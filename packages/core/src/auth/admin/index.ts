/*
 * Users, roles and access administration (logins for existing people, invitations, role changes by
 * two people, account actions, recovery, guards). See docs/handoffs/access-admin.md.
 */
export {
  ACCESS_CHANGE_ENTITY,
  ACCOUNT_ACTIONS,
  appointFirstAdministrator,
  FIRST_APPOINTMENT_WORDS,
  firstAppointmentState,
  pendingChanges,
  proposeAccountAction,
  proposeRoleGrant,
  proposeRoleRemoval,
  type AccountAction,
  type FirstAppointmentState,
  type ProposalResult,
  type ScopeChoice,
} from './changes';
export { accessEvents } from './events';
export { sendOwnPhoneCode, verifyOwnPhone, type OwnPhoneResult } from './own-phone';
export {
  isAccountGuarded,
  markAccountGuarded,
  unmarkAccountGuarded,
  type GuardRef,
} from './guards';
export {
  acceptInvitation,
  createInvitation,
  hashInvitationToken,
  INVITATION_HOURS,
  INVITATION_PATH,
  invitationStatus,
  issueRecoveryLink,
  type InvitationState,
  type IssuedInvitation,
} from './invitations';
export {
  createLoginsFor,
  loginState,
  type CreatedLogin,
  type LoginState,
  type LoginStateValue,
  type SkipReason,
} from './logins';
export {
  accessRecord,
  getAccessChange,
  listAccess,
  listPeopleWithoutLogin,
  listRoles,
  myAccess,
  type AccessListRow,
  type HistoryEntry,
  type RoleHeld,
} from './reads';
export {
  eligibleApprovers,
  isSensitivePattern,
  SENSITIVE_PERMISSIONS,
  STARTER_ROLE_KEY,
} from './shared';
