import { defineResource } from '@solarhr/core';
import {
  agencies,
  applicationReferrals,
  applications,
  hiringDecisions,
  interviews,
  jdTemplates,
  jobOpenings,
  requisitions,
  sourceTypes,
  trackingLinks,
} from '@solarhr/db';
import { recruitmentPermissions as p } from './permissions';

const rw = (read: string, write: string) => ({
  read,
  create: write,
  update: write,
  delete: write,
});

/** Requisitions are scoped by the seat's department and legal entity. */
export const requisitionsResource = defineResource({
  type: 'recruitment.requisition',
  table: requisitions,
  permissions: rw(p['recruitment.requisition.read'], p['recruitment.requisition.create']),
  scope: { entity: requisitions.legalEntityId, department: requisitions.departmentId },
});

/** The same table for the actions that need the manage permission (hold, cancel, close, fill). */
export const requisitionsManageResource = defineResource({
  type: 'recruitment.requisition',
  table: requisitions,
  permissions: rw(p['recruitment.requisition.read'], p['recruitment.requisition.manage']),
  scope: { entity: requisitions.legalEntityId, department: requisitions.departmentId },
});

export const openingsResource = defineResource({
  type: 'recruitment.opening',
  table: jobOpenings,
  permissions: rw(p['recruitment.opening.read'], p['recruitment.opening.manage']),
  scope: { entity: jobOpenings.legalEntityId, department: jobOpenings.departmentId },
});

export const jdTemplatesResource = defineResource({
  type: 'recruitment.jd_template',
  table: jdTemplates,
  permissions: rw(p['recruitment.jd.read'], p['recruitment.jd.manage']),
  scope: {},
  orgWideRead: true,
});

export const sourceTypesResource = defineResource({
  type: 'recruitment.source_type',
  table: sourceTypes,
  permissions: rw(p['recruitment.source.read'], p['recruitment.source.manage']),
  scope: {},
  orgWideRead: true,
});

export const agenciesResource = defineResource({
  type: 'recruitment.agency',
  table: agencies,
  permissions: rw(p['recruitment.source.read'], p['recruitment.source.manage']),
  scope: {},
  orgWideRead: true,
});

export const trackingLinksResource = defineResource({
  type: 'recruitment.tracking_link',
  table: trackingLinks,
  permissions: rw(p['recruitment.source.read'], p['recruitment.source.manage']),
  scope: {},
  orgWideRead: true,
});

/** Applications are scoped by the opening's department and legal entity. */
export const applicationsResource = defineResource({
  type: 'recruitment.application',
  table: applications,
  permissions: rw(p['recruitment.application.read'], p['recruitment.application.create']),
  scope: { entity: applications.legalEntityId, department: applications.departmentId },
});

export const referralsResource = defineResource({
  type: 'recruitment.application_referral',
  table: applicationReferrals,
  permissions: rw(p['recruitment.application.read'], p['recruitment.source.manage']),
  scope: {},
  orgWideRead: true,
});

/** The same table for changes made through the pipeline: moving, rejecting, bulk actions. */
export const applicationsPipelineResource = defineResource({
  type: 'recruitment.application',
  table: applications,
  permissions: rw(p['recruitment.application.read'], p['recruitment.pipeline.manage']),
  scope: { entity: applications.legalEntityId, department: applications.departmentId },
});

/** Messaging a candidate needs the send permission over the application's scope. */
export const applicationsMessageResource = defineResource({
  type: 'recruitment.application',
  table: applications,
  permissions: rw(p['recruitment.application.read'], p['recruitment.message.send']),
  scope: { entity: applications.legalEntityId, department: applications.departmentId },
});

/** Candidate notes, tags, merges and resume confirmation need the candidate permission. */
export const applicationsCandidateResource = defineResource({
  type: 'recruitment.application',
  table: applications,
  permissions: rw(p['recruitment.application.read'], p['recruitment.candidate.manage']),
  scope: { entity: applications.legalEntityId, department: applications.departmentId },
});

/** The talent pool reads applications under its own permission (scope still applies). */
export const applicationsPoolResource = defineResource({
  type: 'recruitment.application',
  table: applications,
  permissions: rw(p['recruitment.pool.read'], p['recruitment.pool.read']),
  scope: { entity: applications.legalEntityId, department: applications.departmentId },
});

/** Interviews are scoped by the application's department and legal entity (copied onto the interview). */
export const interviewsResource = defineResource({
  type: 'recruitment.interview',
  table: interviews,
  permissions: rw(p['recruitment.interview.read'], p['recruitment.interview.manage']),
  scope: { entity: interviews.legalEntityId, department: interviews.departmentId },
});

/** Hire and no-hire decisions: read with the scorecard permission, proposed with the decision permission. */
export const hiringDecisionsResource = defineResource({
  type: 'recruitment.hiring_decision',
  table: hiringDecisions,
  permissions: rw(p['recruitment.scorecard.read'], p['recruitment.decision.propose']),
  scope: { entity: hiringDecisions.legalEntityId, department: hiringDecisions.departmentId },
});

/** Hiring analytics counts requisitions; which of them a viewer sees is decided in analytics. */
export const analyticsResource = defineResource({
  type: 'recruitment.requisition',
  table: requisitions,
  permissions: rw(p['recruitment.analytics.read'], p['recruitment.cost.manage']),
  scope: { entity: requisitions.legalEntityId, department: requisitions.departmentId },
});
