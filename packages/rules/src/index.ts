/**
 * @solarhr/rules — pure rules engine: versioned, effective-dated, scoped rule packs; exact money
 * and rate arithmetic; a safe formula language with explain output; pins for reproducibility.
 * No database, file-system or network code.
 */
export const packageName = '@solarhr/rules' as const;

export { RulesError, type RulesErrorCode } from './errors';
export * from './rational';
export * from './dates';
export * from './model';
export * from './scope';
export * from './values';
export { evaluateSlabs, evaluateLookup, dueDate } from './tables';
export * from './serialize';
export {
  regimeSelectorKey,
  regimeSelectorDefinition,
  isRegimeSelectorKey,
  versionShapeIssues,
  findOverlaps,
  assertNoOverlaps,
  assertTransition,
  datesOverlap,
} from './validate';
export {
  RuleBook,
  RuleSession,
  Resolution,
  ruleAccess,
  dayBefore,
  type Resolver,
  type ResolveQuery,
  type PeriodQuery,
  type Segment,
  type RuleBookInput,
} from './book';
export { diffPins, draftImpact, type PackDifference } from './simulate';
export {
  InMemoryRuleRepository,
  loadRuleBook,
  loadPinnedBook,
  type RuleRepository,
} from './repository';

export {
  DEFAULT_LIMITS,
  FormulaError,
  type FormulaDiagnostic,
  type FormulaErrorCode,
  type FormulaLimits,
  type Node as FormulaNode,
  type Span,
} from './formula/ast';
export { parseFormula } from './formula/parser';
export { FUNCTIONS, type StaticType, type References } from './formula/checker';
export {
  checkFormula,
  compileFormula,
  evaluateFormula,
  formatExplain,
  FormulaEvalError,
  type CompiledFormula,
  type CompileOptions,
  type EvaluateOptions,
  type EvaluationResult,
  type ExplainStep,
  type FormulaEnvInput,
  type InputValue,
  type ResultType,
  type RuleAccess,
} from './formula/formula';
export {
  checkComponents,
  compileComponents,
  evaluateComponents,
  type CompiledComponent,
  type CompiledComponents,
  type ComponentExplain,
  type ComponentsResult,
} from './formula/components';
