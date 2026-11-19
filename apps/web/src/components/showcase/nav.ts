export const componentGroups = [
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
] as const;
export type ComponentGroup = (typeof componentGroups)[number];

export const patternNames = [
  'collection',
  'record',
  'board',
  'canvas',
  'wizard',
  'calendar',
  'dashboard',
  'form',
  'empty',
] as const;
export type PatternName = (typeof patternNames)[number];

export const screenNames = [
  'home',
  'org-chart',
  'pipeline',
  'candidate',
  'offer',
  'portal',
  'verification',
  'payroll',
  'payslip',
  'expenses',
] as const;
export type ScreenName = (typeof screenNames)[number];

export const screenHref = (s: ScreenName) =>
  s === 'portal' ? '/showcase/portal' : `/showcase/screens/${s}`;
