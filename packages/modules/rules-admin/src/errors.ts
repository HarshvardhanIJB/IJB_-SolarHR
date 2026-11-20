import { ConflictError, ValidationError } from '@solarhr/core';

/** A rule change refused because it is not allowed (translation key `errors.rules.*`). */
export class RuleRefusedError extends ConflictError {
  constructor(
    code: string,
    readonly params: Record<string, string | number> = {},
    message?: string,
  ) {
    super(code, message ?? code);
  }
}

/** One problem with a draft, attached to the field it belongs to. */
export interface FieldIssue {
  /** Field name, or `_version` for dates, scope and regime. */
  field: string;
  /** Stable code, mapped to a translation key `rules.issues.<code>`. */
  code: string;
  /** English text for logs and tests; screens use the code. */
  message: string;
  line?: number;
  column?: number;
  /** Position inside a table value, e.g. `rows.2.upTo`. */
  path?: string;
  params?: Record<string, string | number>;
}

/** Thrown where a result with issues cannot be returned. */
export class RuleInvalidError extends ValidationError {
  constructor(readonly issues: FieldIssue[]) {
    super('errors.rules.invalid', issues[0]?.message ?? 'invalid');
  }
}
