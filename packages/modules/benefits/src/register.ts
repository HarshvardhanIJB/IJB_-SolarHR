import { defineApprovalEntity } from '@solarhr/core';
import '@solarhr/module-org';
import '@solarhr/module-people';
import '@solarhr/module-payroll-run';
import { ENROLMENT_ENTITY } from './constants';
import { registerBenefitDocumentOwners } from './documents';
import {
  onEnrolmentApproved,
  onEnrolmentRejected,
  onEnrolmentSentBack,
  onEnrolmentWithdrawn,
} from './enrolments';
import { registerBenefitPayrollSource } from './payroll';
import { benefitPermissions as p } from './permissions';

let done = false;

/** The approval entity, the document owners and the payroll seam (idempotent; runs on import). */
export function registerBenefitsModule(): void {
  if (done) return;
  done = true;
  defineApprovalEntity({
    entityType: ENROLMENT_ENTITY,
    subject: 'person',
    readPermission: p['benefits.enrolment.read'],
    onApproved: onEnrolmentApproved,
    onRejected: onEnrolmentRejected,
    onSentBack: onEnrolmentSentBack,
    onWithdrawn: onEnrolmentWithdrawn,
  });
  registerBenefitDocumentOwners();
  registerBenefitPayrollSource();
}
