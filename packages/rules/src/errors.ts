/**
 * Errors raised by the rules engine. `code` is stable and meant to be mapped to a translation key
 * by the UI; `message` is English for logs and developers; `details` carries the parameters.
 */
export type RulesErrorCode =
  | 'INVALID_DATE'
  | 'INVALID_SCOPE'
  | 'INVALID_PERIOD'
  | 'INVALID_NUMBER'
  | 'INVALID_PACK'
  | 'INVALID_VERSION'
  | 'INVALID_TRANSITION'
  | 'UNKNOWN_PACK'
  | 'UNKNOWN_FIELD'
  | 'UNKNOWN_VERSION'
  | 'FIELD_KIND'
  | 'OVERLAP'
  | 'NO_RULE'
  | 'NO_REGIME'
  | 'AMBIGUOUS_RULE'
  | 'PIN_VERSION_MISSING'
  | 'DIVISION_BY_ZERO'
  | 'NUMBER_TOO_LARGE'
  | 'MONEY_OUT_OF_RANGE'
  | 'NO_SLAB'
  | 'NO_LOOKUP_MATCH'
  | 'NOT_DUE'
  | 'INVALID_ARGUMENT'
  | 'VARIABLE_MISSING'
  | 'VARIABLE_TYPE'
  | 'STEP_LIMIT'
  | 'TYPE_MISMATCH'
  | 'FORMULA_INVALID';

export class RulesError extends Error {
  readonly code: RulesErrorCode;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(
    code: RulesErrorCode,
    message: string,
    details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'RulesError';
    this.code = code;
    this.details = details;
  }
}

/** Own-property read that never reaches the prototype chain (`constructor`, `__proto__`, …). */
export function ownValue<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}
