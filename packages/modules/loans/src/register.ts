import { defineApprovalEntity } from '@solarhr/core';
import '@solarhr/module-org';
import '@solarhr/module-people';
import { CHANGE_ENTITY, LOAN_ENTITY } from './constants';
import {
  onChangeApproved,
  onChangeRejected,
  onChangeWithdrawn,
  onLoanApproved,
  onLoanRejected,
  onLoanWithdrawn,
} from './loans';
import { registerLoanPayrollSource } from './payroll';
import { loanPermissions as p } from './permissions';

let done = false;

/** Declares the approval entities and plugs into payroll (idempotent; runs when the package is imported). */
export function registerLoansModule(): void {
  if (done) return;
  done = true;
  defineApprovalEntity({
    entityType: LOAN_ENTITY,
    subject: 'person',
    readPermission: p['loans.loan.read'],
    onApproved: onLoanApproved,
    onRejected: onLoanRejected,
    onWithdrawn: onLoanWithdrawn,
  });
  defineApprovalEntity({
    entityType: CHANGE_ENTITY,
    subject: 'person',
    readPermission: p['loans.loan.read'],
    onApproved: onChangeApproved,
    onRejected: onChangeRejected,
    onWithdrawn: onChangeWithdrawn,
  });
  registerLoanPayrollSource();
}
