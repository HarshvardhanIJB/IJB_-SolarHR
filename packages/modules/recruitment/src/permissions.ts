import { definePermissions } from '@solarhr/core';

/** Permission catalogue of the recruitment module (WP-13). Granted by `reference.ts`. */
export const recruitmentPermissions = definePermissions({
  'recruitment.requisition.read': 'View hiring requisitions in scope',
  'recruitment.requisition.create': 'Create, edit and submit requisitions for seats in scope',
  'recruitment.requisition.manage':
    'Put approved requisitions on hold, cancel, close or mark them filled in scope',
  'recruitment.opening.read': 'View job openings in scope',
  'recruitment.opening.manage': 'Create, edit, publish, unpublish and close job openings in scope',
  'recruitment.jd.read': 'View the job description library',
  'recruitment.jd.manage': 'Create and change job description templates',
  'recruitment.source.read': 'View sources, agencies and tracking links',
  'recruitment.source.manage': 'Manage agencies, tracking links and referral rewards',
  'recruitment.application.read': 'View applications (and resumes) in scope',
  'recruitment.application.create':
    'Enter an application on behalf of a person (walk-in, referral)',
  'recruitment.application.contact.read':
    'See applicants’ phone numbers and e-mail without masking',
  // WP-14 pipeline and candidates
  'recruitment.pipeline.manage':
    'Move applications between stages, reject with a reason and act in bulk in scope',
  'recruitment.pipeline.settings':
    'Manage stage sets, rejection reasons, candidate tags, message templates and candidate status labels',
  'recruitment.candidate.manage':
    'Write notes, tag, merge or dismiss duplicate candidates, confirm resume fields and edit profiles in scope',
  'recruitment.message.send': 'Send e-mail and SMS to candidates from templates in scope',
  'recruitment.pool.read': 'Search the talent pool of past candidates in scope',
  'recruitment.application.export': 'Export applications and candidates to Excel',
  'recruitment.settings.manage':
    'Switch resume extraction on or off and set the talent pool retention period',
  // WP-15 interviews, scorecards, screening, checks
  'recruitment.interview.read': 'View interviews and the interview calendar in scope',
  'recruitment.interview.manage':
    'Schedule, reschedule and cancel interviews, set panels and record no-shows in scope',
  'recruitment.interview.participate':
    'Take part in interviews you are on the panel of: see the candidate without contact details and give feedback',
  'recruitment.interview.settings':
    'Manage interview rounds, scorecard templates, screening questions and how many references are needed',
  'recruitment.scorecard.read':
    'See every submitted scorecard of applications in scope (a panel member still sees others only after submitting their own)',
  'recruitment.decision.propose': 'Propose a hire or no-hire decision for approval in scope',
  'recruitment.assessment.manage': 'Send assessment links and record results in scope',
  'recruitment.check.read': 'See references and background checks in scope',
  'recruitment.check.manage':
    'Record references, start background checks and record their results in scope',
  // WP-19 hiring analytics
  'recruitment.analytics.read':
    'See hiring analytics, with applicants’ offer outcomes and joining days, for the requisitions you manage, recruit for or raised, in scope',
  'recruitment.analytics.read_all':
    'See hiring analytics, with applicants’ offer outcomes and joining days, for every requisition in scope',
  'recruitment.cost.manage': 'Record and void what hiring cost on requisitions in scope',
});
export type RecruitmentPermission = keyof typeof recruitmentPermissions;

/** Director approval applies to grades at or above this rank (0 = C-Suite, 3 = L3). Demo value. */
export const DEMO_DIRECTOR_GRADE_RANK = 3;

/** The requisition workflow's name in the demo (a real site's has no "(by grade, demo)"). */
export const REQUISITION_WORKFLOW_NAME = 'Manpower requisition approval (by grade, demo)';
