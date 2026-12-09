/* Constants safe to import from browser code. */
export const MOVEMENT_KINDS = ['transfer', 'promotion', 'redesignation'] as const;
export type MovementKind = (typeof MOVEMENT_KINDS)[number];

export const TEAM_HANDLING = ['stay', 'follow', 'reassign'] as const;
export type TeamHandling = (typeof TEAM_HANDLING)[number];

export const MOVEMENT_STATUSES = [
  'pending',
  'sent_back',
  'scheduled',
  'applied',
  'rejected',
  'withdrawn',
  'cancelled',
  'failed',
] as const;
export type MovementStatus = (typeof MOVEMENT_STATUSES)[number];
