import { defineApprovalEntity, defineNotificationEvent } from '@solarhr/core';
import '@solarhr/module-onboarding';
import '@solarhr/module-org';
import '@solarhr/module-people';
import { registerTaxDeclarationSource } from '@solarhr/module-payroll-run';
import { EVENTS, REOPEN_ENTITY, WINDOW_ENTITY } from './constants';
import { taxPermissions as p } from './permissions';
import { onReopenApproved, onReopenRejected, onReopenWithdrawn } from './reopen';
import { declarationSource } from './source';
import { onWindowApproved, onWindowRejected } from './windows';

let done = false;

/** Declares the approvals and notices and gives the pay run its declarations (idempotent). */
export function registerTaxDeclarationsModule(): void {
  registerTaxDeclarationSource(declarationSource);
  if (done) return;
  done = true;
  defineApprovalEntity({
    entityType: WINDOW_ENTITY,
    subject: 'none',
    noSubjectReason: 'The dates apply to every employee; no one person is their subject.',
    readPermission: p['tax.window.read'],
    onApproved: onWindowApproved,
    onRejected: onWindowRejected,
    onWithdrawn: onWindowRejected,
  });
  defineApprovalEntity({
    entityType: REOPEN_ENTITY,
    subject: 'person',
    readPermission: p['tax.declaration.verify'],
    onApproved: onReopenApproved,
    onRejected: onReopenRejected,
    onWithdrawn: onReopenWithdrawn,
  });
  defineNotificationEvent({
    key: EVENTS.proofRejected,
    variables: [],
    defaultChannels: ['in_app'],
    english: {
      title: 'A tax proof needs your attention',
      body: 'Payroll sent back one of your tax proofs. Open your tax page to see why.',
    },
  });
  defineNotificationEvent({
    key: EVENTS.regimeReopened,
    variables: [],
    defaultChannels: ['in_app'],
    english: {
      title: 'You can change your tax regime',
      body: 'Payroll reopened your choice of tax regime. Submit your declaration again to change it.',
    },
  });
}
