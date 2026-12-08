/* Plain constants, safe to import from browser code. */
export const ASSET_FAMILIES = ['equipment', 'consumable', 'access'] as const;
export type AssetFamily = (typeof ASSET_FAMILIES)[number];

export const ASSET_STATUSES = ['in_stock', 'issued', 'under_repair', 'lost', 'retired'] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

export const CONDITIONS = ['new', 'good', 'fair', 'damaged'] as const;
export type Condition = (typeof CONDITIONS)[number];

export const CLEARANCE_OUTCOMES = ['returned', 'returned_damaged', 'not_returned'] as const;
export type ClearanceOutcome = (typeof CLEARANCE_OUTCOMES)[number];

export type HoldingOutcome = 'held' | ClearanceOutcome | 'cancelled';

export const RECOVERY_BASES = ['depreciated_value', 'purchase_value', 'none'] as const;
export type RecoveryBasis = (typeof RECOVERY_BASES)[number];

export const DEPRECIATION_METHODS = ['straight_line', 'declining_balance', 'none'] as const;
export type DepreciationMethod = (typeof DEPRECIATION_METHODS)[number];

export const REPORT_KINDS = ['lost', 'damaged'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
