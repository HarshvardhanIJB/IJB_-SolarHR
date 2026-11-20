import { definePermissions } from '@solarhr/core';

/** Permission catalogue of the recruitment module (WP-13). Seeded onto the starter roles. */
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
});
export type RecruitmentPermission = keyof typeof recruitmentPermissions;
