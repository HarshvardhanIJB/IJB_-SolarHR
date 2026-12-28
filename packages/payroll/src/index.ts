/**
 * @solarhr/payroll — pure payroll engine (PAY-04). One employee's pay for one period, and a whole
 * run, as a function of its inputs and a rule book from @solarhr/rules, with line-by-line explain
 * output and the pinned rule versions. No database, network, file system, clock or random code;
 * money is bigint paise; every rounding comes from a pack or a policy formula.
 */
export const packageName = '@solarhr/payroll' as const;

export * from './input';
export * from './output';
export { toJson, fromJson } from './json';
export { computeEmployee, parseEmployeeInput, totalsOf, type ComputeOptions } from './employee';
export { computeRun, establishmentKey, type RunOptions } from './run';
export {
  replayEmployee,
  replayRun,
  diffResults,
  type Difference,
  type ReplayOptions,
  type ReplayReport,
} from './replay';
export {
  projectionTaxCalculator,
  type TaxCalculator,
  type TaxRequest,
  type TaxResult,
  type TaxServices,
  type IncomeTaxOutcome,
} from './tax';
export * from './tax/index';
export { DEFAULT_MID_PERIOD, strategyFor } from './policy';
export { arrearsCode, TDS_CODE } from './arrears';
export * from './settlement/index';

export * from './overtime';
