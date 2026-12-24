/** Names the module's rows, files and links go by. */
export const AUDIT = {
  settings: 'learning.settings',
  skill: 'learning.skill',
  certificationType: 'learning.certification_type',
  personSkill: 'learning.person_skill',
  personCertification: 'learning.person_certification',
  requirement: 'learning.requirement',
  training: 'learning.training',
  courseItem: 'learning.course_item',
  rule: 'learning.rule',
  assignment: 'learning.assignment',
  session: 'learning.session',
  nomination: 'learning.nomination',
  plan: 'learning.plan',
  assessment: 'learning.assessment',
  attempt: 'learning.attempt',
} as const;

/** Document types of the module (reference data). */
export const CERTIFICATE_DOCUMENT_TYPE = 'learning_certificate';
export const MATERIAL_DOCUMENT_TYPE = 'learning_material';
export const PASS_DOCUMENT_TYPE = 'learning_pass_certificate';

/** Who owns a document of the module. */
export const CERTIFICATION_OWNER = 'learning.certification';
export const COURSE_ITEM_OWNER = 'learning.course_item';
export const ATTEMPT_OWNER = 'learning.attempt';

/** The letter a passed assessment produces (a template the company may reword). */
export const PASS_TEMPLATE_KEY = 'learning_pass_certificate';

/** Uploaded course videos live under this prefix of the object store. */
export const VIDEO_PREFIX = 'learning-videos/';
export const VIDEO_MEDIA_TYPES = ['video/mp4', 'video/webm'] as const;
/** The largest video accepted: the server reads it once to check what it is. */
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;

export const PATHS = {
  mine: '/staff/learning',
  person: (personId: string) => `/staff/learning/people/${personId}`,
  tracking: '/staff/learning/tracking',
  certifications: '/staff/learning/certifications',
  session: (id: string) => `/staff/learning/sessions/${id}`,
} as const;
