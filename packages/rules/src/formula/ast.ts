import { RulesError } from '../errors';
import type { Rational } from '../rational';

export interface Span {
  readonly start: number;
  readonly end: number;
}

export type BinaryOp = '+' | '-' | '*' | '/' | '==' | '!=' | '<' | '<=' | '>' | '>=' | 'and' | 'or';

interface Base {
  readonly span: Span;
  /** Height of this subtree (literal = 0). */
  readonly depth: number;
}

export type Node =
  | (Base & { readonly type: 'number'; readonly value: Rational; readonly pct: boolean })
  | (Base & { readonly type: 'money'; readonly paise: bigint })
  | (Base & { readonly type: 'text'; readonly value: string })
  | (Base & { readonly type: 'boolean'; readonly value: boolean })
  | (Base & { readonly type: 'ref'; readonly name: string })
  | (Base & { readonly type: 'rule'; readonly pack: string; readonly field: string })
  | (Base & { readonly type: 'unary'; readonly op: '-' | 'not'; readonly arg: Node })
  | (Base & {
      readonly type: 'binary';
      readonly op: BinaryOp;
      readonly left: Node;
      readonly right: Node;
    })
  | (Base & { readonly type: 'in'; readonly value: Node; readonly items: readonly Node[] })
  | (Base & {
      readonly type: 'call';
      readonly name: string;
      readonly nameSpan: Span;
      readonly args: readonly Node[];
    });

export const LITERAL_TYPES: ReadonlySet<Node['type']> = new Set([
  'number',
  'money',
  'text',
  'boolean',
]);

/** Resource limits. Every formula is bounded in size, nesting and work. */
export interface FormulaLimits {
  /** Characters of source. */
  readonly maxLength: number;
  /** Nesting depth of the expression tree (also bounds parser and evaluator recursion). */
  readonly maxDepth: number;
  /** Evaluated nodes per evaluation (shared across a component set). */
  readonly maxSteps: number;
  /** Items in an `in [...]` list and arguments to one call. */
  readonly maxItems: number;
  /** Components in one set. */
  readonly maxComponents: number;
}

export const DEFAULT_LIMITS: FormulaLimits = Object.freeze({
  maxLength: 4000,
  maxDepth: 64,
  maxSteps: 20_000,
  maxItems: 100,
  maxComponents: 200,
});

export type FormulaErrorCode =
  | 'SYNTAX'
  | 'INVALID_NUMBER'
  | 'UNTERMINATED_STRING'
  | 'TOO_LONG'
  | 'TOO_DEEP'
  | 'TOO_MANY_ITEMS'
  | 'UNKNOWN_REFERENCE'
  | 'UNKNOWN_PACK'
  | 'UNKNOWN_FIELD'
  | 'UNKNOWN_FUNCTION'
  | 'TYPE_MISMATCH'
  | 'ARGUMENT_COUNT'
  | 'INVALID_ARGUMENT'
  | 'RESULT_TYPE'
  | 'CYCLE'
  | 'DUPLICATE_NAME'
  | 'NAME_CONFLICT'
  | 'TOO_MANY_COMPONENTS';

/** A positioned problem in a formula. `line`/`column` are 1-based; `start`/`end` are offsets. */
export interface FormulaDiagnostic {
  readonly code: FormulaErrorCode;
  readonly message: string;
  readonly start: number;
  readonly end: number;
  readonly line: number;
  readonly column: number;
  readonly params: Readonly<Record<string, string | number>>;
  /** Set by component compilation. */
  readonly component?: string;
  readonly part?: 'formula' | 'eligibility';
}

export function position(source: string, offset: number): { line: number; column: number } {
  let line = 1;
  let column = 1;
  const end = Math.min(offset, source.length);
  for (let i = 0; i < end; i++) {
    if (source[i] === '\n') {
      line++;
      column = 1;
    } else column++;
  }
  return { line, column };
}

export function diagnostic(
  source: string,
  code: FormulaErrorCode,
  message: string,
  span: Span,
  params: Record<string, string | number> = {},
): FormulaDiagnostic {
  return {
    code,
    message,
    start: span.start,
    end: span.end,
    ...position(source, span.start),
    params,
  };
}

/** Thrown when a formula fails validation; carries every diagnostic found. */
export class FormulaError extends RulesError {
  readonly diagnostics: readonly FormulaDiagnostic[];
  constructor(diagnostics: readonly FormulaDiagnostic[]) {
    const first = diagnostics[0];
    super(
      'FORMULA_INVALID',
      first ? `${first.message} (line ${first.line}, column ${first.column})` : 'Invalid formula.',
      { count: diagnostics.length },
    );
    this.name = 'FormulaError';
    this.diagnostics = diagnostics;
  }
}
