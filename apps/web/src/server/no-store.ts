/*
 * Answers no browser or proxy may keep: a paper drawn with identifiers in full exists only on the
 * screen that asked for it.
 */

export const UNCACHED_PROCEDURES: readonly string[] = [
  'payrollOutputs.slips.fullCopy',
  'settlements.statement.fullCopy',
];

/** For tRPC's `responseMeta`: a batch holding one of them is not kept either. */
export const cacheMeta = (paths: readonly string[] | undefined) =>
  paths?.some((path) => UNCACHED_PROCEDURES.includes(path))
    ? { headers: { 'cache-control': 'no-store' } }
    : {};
