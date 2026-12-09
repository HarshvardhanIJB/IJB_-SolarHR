export const POLICY_PACK = 'asset_policy';
export const COUNTRY = 'IN';
/** The lookup dimension of the policy's per-type fields: the asset type code. */
export const TYPE_DIMENSION = 'asset_type';

export const RECOVERY_ENTITY = 'assets.recovery';
export const WRITE_OFF_ENTITY = 'assets.write_off';

export const ASSET_OWNER_TYPE = 'assets.asset';
export const REPORT_OWNER_TYPE = 'assets.report';

export const DOCUMENT_TYPES = {
  photo: 'asset_photo',
  purchase: 'asset_purchase',
  handover: 'asset_handover',
} as const;

export const AUDIT = {
  type: 'assets.type',
  asset: 'assets.asset',
  handover: 'assets.handover',
  holding: 'assets.holding',
  kit: 'assets.kit',
  report: 'assets.report',
  clearance: 'assets.clearance',
  writeOff: 'assets.write_off',
} as const;
