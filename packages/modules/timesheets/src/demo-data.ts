/*
 * Invented demo set-up: who fills timesheets and what the two demo projects of the expense register
 * look like. Not policy.
 */

/** Departments of the demo company that log their time to projects. */
export const DEMO_FILLER_DEPARTMENTS = ['ENG', 'PROJ', 'SITE', 'QA'] as const;

export const DEMO_PROJECT_DETAILS = [
  {
    code: 'SITE-ALPHA',
    clientName: 'Demo Textiles (client)',
    siteName: 'Chakan rooftop',
    tasks: ['Design and drawings', 'Installation', 'Commissioning'],
  },
  {
    code: 'SITE-BETA',
    clientName: 'Demo Foods (client)',
    siteName: 'Satara ground mount',
    tasks: ['Survey', 'Civil works', 'Electrical works'],
  },
] as const;
