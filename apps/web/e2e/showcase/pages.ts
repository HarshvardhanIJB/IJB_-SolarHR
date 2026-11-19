/** Every showcase page, for visual baselines and the accessibility sweep. */
export const componentPages = [
  'actions',
  'inputs',
  'pickers',
  'display',
  'feedback',
  'overlays',
  'navigation',
  'data',
  'media',
  'charts',
  'boards',
].map((g) => ({ name: `components-${g}`, path: `/showcase/components/${g}` }));

export const patternPages = [
  'collection',
  'record',
  'board',
  'canvas',
  'wizard',
  'calendar',
  'dashboard',
  'form',
  'empty',
].map((p) => ({ name: `patterns-${p}`, path: `/showcase/patterns/${p}` }));

export const screenPages = [
  { name: 'screen-home', path: '/showcase/screens/home' },
  { name: 'screen-org-chart', path: '/showcase/screens/org-chart' },
  { name: 'screen-pipeline', path: '/showcase/screens/pipeline' },
  { name: 'screen-candidate', path: '/showcase/screens/candidate' },
  { name: 'screen-offer', path: '/showcase/screens/offer' },
  { name: 'screen-portal', path: '/showcase/portal' },
  { name: 'screen-verification', path: '/showcase/screens/verification' },
  { name: 'screen-payroll', path: '/showcase/screens/payroll' },
  { name: 'screen-payslip', path: '/showcase/screens/payslip' },
  { name: 'screen-expenses', path: '/showcase/screens/expenses' },
];

export const allPages = [
  { name: 'foundations', path: '/showcase' },
  ...componentPages,
  ...patternPages,
  ...screenPages,
];
