/*
 * Names of the payroll engine's own lines. The engine names its statutory lines with keys such as
 * `payroll.line.pf.employee`; a line of a salary structure carries the structure's own label. A
 * stored breakdown keeps what the engine produced, so names are resolved when a line is shown or a
 * letter is built, never from the frozen label: versions saved before a name existed read correctly.
 * Screens use translation keys under `offers.breakdown.lines` (the same words as compensation's
 * breakdown panel); a unit test keeps this list and those keys together. These English names are the
 * document text of the letters. A line with no name reads as a neutral text, never as its key.
 */

export const LINE_NAMES: Record<string, string> = {
  pf_employee: 'PF (employee)',
  pf_employer_total: 'PF (employer)',
  pf_eps: 'Pension (EPS)',
  pf_employer_epf: 'PF (employer EPF)',
  pf_edli: 'EDLI',
  pf_admin_share: 'PF admin charges',
  pf_voluntary: 'Voluntary PF',
  pf_admin: 'PF admin charges',
  esi_employee: 'ESI (employee)',
  esi_employer: 'ESI (employer)',
  pt_employee: 'Professional tax',
  tds: 'Income tax (TDS)',
  lwf_employee: 'Labour welfare fund (employee)',
  lwf_employer: 'Labour welfare fund (employer)',
};

/** What a line with no name is called. */
export const NEUTRAL_LINE_NAME = 'Other statutory item';

const ENGINE_PREFIX = /^payroll\./;

/** The key of an engine line (`payroll.line.pf.employee` → `pf_employee`), or null for a structure's own label. */
export function lineKeyOf(label: string): string | null {
  if (!ENGINE_PREFIX.test(label)) return null;
  return label.replace(/^payroll\.line\./, '').replace(/\./g, '_');
}

/** The readable name of a stored line: its own label, or the engine line's name, or a neutral text. */
export function lineName(line: { code: string; label: string }): string {
  const key = lineKeyOf(line.label);
  if (key === null) return line.label;
  return LINE_NAMES[key] ?? NEUTRAL_LINE_NAME;
}
