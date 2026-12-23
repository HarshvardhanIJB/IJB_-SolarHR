import { definePermissions, defineTemplateKey } from '@solarhr/core';

/** Permission catalogue of transfers, promotions and redesignations (WP-55). */
export const movementPermissions = definePermissions({
  'movements.move.read': 'View transfers, promotions and redesignations in scope',
  'movements.move.propose': 'Propose a transfer, promotion or redesignation for people in scope',
  'movements.move.cancel':
    'Cancel an approved move before it takes effect (not one’s own proposal)',
  'movements.pay_marker.read': 'See which moves are waiting for a pay revision',
  'movements.pay_marker.manage': 'Mark a pay revision after a move as dealt with',
});
export type MovementPermission = keyof typeof movementPermissions;

type Grant = MovementPermission | [MovementPermission, 'team'];

export const ROLE_GRANTS: Record<string, Grant[]> = {
  admin: Object.keys(movementPermissions) as MovementPermission[],
  hr_admin: Object.keys(movementPermissions) as MovementPermission[],
  hr_executive: ['movements.move.read', 'movements.move.propose', 'movements.pay_marker.read'],
  hiring_manager: [
    ['movements.move.read', 'team'],
    ['movements.move.propose', 'team'],
  ],
  director: ['movements.move.read'],
  payroll: ['movements.move.read', 'movements.pay_marker.read', 'movements.pay_marker.manage'],
};

export const MOVE_ENTITY = 'movements.move';
export const AUDIT = 'movements.move';
export const LETTER_DOCUMENT_TYPE = 'movement_letter';
/** Letter template keys the letters read; movements' reference data supplies each one. */
export const LETTER_TEMPLATES = {
  transfer: defineTemplateKey('document', 'movement_transfer_letter'),
  promotion: defineTemplateKey('document', 'movement_promotion_letter'),
  redesignation: defineTemplateKey('document', 'movement_redesignation_letter'),
} as const;
