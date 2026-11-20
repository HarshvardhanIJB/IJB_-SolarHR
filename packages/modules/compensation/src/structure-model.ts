import type { StructureComponentSnapshot } from '@solarhr/db';
import type { SalaryVersion, StructureComponent } from '@solarhr/payroll';
import type { ComponentDefinition, FormulaType } from '@solarhr/rules';

/*
 * How a structure becomes payroll input. A structure is a list of components in the rules formula
 * language. Two variables are always declared for the formulas: the employee's annual pay
 * (`annual_pay`, paise) and the grade code (`grade`, text), so a component can be written as a
 * share of pay or look up a grade entitlement (`lookup(grade_allowances.conveyance, grade)`).
 */

import { ANNUAL_PAY_VARIABLE, COMPONENT_CODE, GRADE_VARIABLE } from './constants';

export { ANNUAL_PAY_VARIABLE, COMPONENT_CODE, GRADE_VARIABLE };

export const structureVariables: Readonly<Record<string, FormulaType>> = {
  [ANNUAL_PAY_VARIABLE]: 'money',
  [GRADE_VARIABLE]: 'text',
};

export function toDefinitions(components: readonly StructureComponentSnapshot[]) {
  return components.map(
    (c): ComponentDefinition => ({
      name: c.code,
      label: c.label,
      formula: c.formula,
      ...(c.eligibility ? { eligibility: c.eligibility } : {}),
    }),
  );
}

/** The payroll engine's component list for a structure. */
export function toEngineComponents(
  components: readonly StructureComponentSnapshot[],
): StructureComponent[] {
  return components.map((c) => ({
    name: c.code,
    formula: c.formula,
    ...(c.eligibility ? { eligibility: c.eligibility } : {}),
    labelKey: c.label,
    ...(c.paid ? { pay: { category: c.category, prorate: c.prorate, taxable: c.taxable } } : {}),
  }));
}

export function engineVariables(annualPaise: bigint, gradeCode: string): SalaryVersion['variables'] {
  return {
    [ANNUAL_PAY_VARIABLE]: { type: 'money', value: annualPaise },
    [GRADE_VARIABLE]: { type: 'text', value: gradeCode },
  };
}

/** A salary version for the payroll engine from a stored structure and an assigned annual pay. */
export function toSalaryVersion(input: {
  effectiveFrom: string;
  components: readonly StructureComponentSnapshot[];
  annualPaise: bigint;
  gradeCode: string;
}): SalaryVersion {
  return {
    effectiveFrom: input.effectiveFrom,
    components: toEngineComponents(input.components),
    variables: engineVariables(input.annualPaise, input.gradeCode),
  };
}
