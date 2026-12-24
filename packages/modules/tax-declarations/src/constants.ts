/** Approval entity of a change to the declaration dates (the cut-off moves tax). */
export const WINDOW_ENTITY = 'tax.declaration_window';
/** Approval entity of reopening a locked tax regime for one person. */
export const REOPEN_ENTITY = 'tax.regime_reopen';

/** The restricted document type of a proof. */
export const PROOF_TYPE = 'tax_proof';
/**
 * A permission no role holds: the proof type names it as its `readPermission`, so the generic
 * document routes can never list or open a proof. Only this module adds it, for one checked read.
 */
export const PROOF_ACCESS = 'tax.proof.file_access';
/** What a proof is attached to (never registered as a client-driven document owner). */
export const PROOF_OWNER = 'tax.declaration';

/** Cipher purposes of the sealed columns. */
export const SEAL = {
  data: 'tax_declarations.data',
  amount: 'tax_proof_decisions.amount',
} as const;

export const AUDIT = {
  declaration: 'tax.declaration',
  proof: 'tax.proof',
  decision: 'tax.proof_decision',
  reopen: 'tax.regime_reopen',
  window: 'tax.declaration_window',
  settings: 'tax.declaration_settings',
} as const;

export const EVENTS = {
  proofRejected: 'tax.proof.rejected',
  regimeReopened: 'tax.regime.reopened',
} as const;

/** The database flag under which this module reads for the pay engine or an approval. */
export const ENGINE_FLAG = 'solarhr.tax_engine';
