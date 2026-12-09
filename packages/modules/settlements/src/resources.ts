import { bonusRunPeople, bonusRuns, gratuityAccruals, settlements } from '@solarhr/db';
import { defineResource } from '@solarhr/core';
import { AUDIT } from './constants';
import { settlementPermissions as p } from './permissions';

/*
 * Scoped resources. A settlement is scoped by its legal entity, department and person (a
 * department-scoped payroll user sees only that department's leavers). Bonus runs and accruals are
 * scoped by legal entity; a bonus run's people also by department and person.
 */

export const settlementsResource = defineResource({
  type: AUDIT.settlement,
  table: settlements,
  permissions: {
    read: p['settlements.settlement.read'],
    create: p['settlements.settlement.open'],
    update: p['settlements.settlement.prepare'],
    delete: p['settlements.settlement.prepare'],
  },
  scope: {
    entity: settlements.legalEntityId,
    department: settlements.departmentId,
    subject: settlements.personId,
  },
});

export const bonusRunsResource = defineResource({
  type: AUDIT.bonusRun,
  table: bonusRuns,
  permissions: {
    read: p['settlements.bonus.read'],
    create: p['settlements.bonus.prepare'],
    update: p['settlements.bonus.prepare'],
    delete: p['settlements.bonus.prepare'],
  },
  scope: { entity: bonusRuns.legalEntityId },
});

export const bonusPeopleResource = defineResource({
  type: AUDIT.bonusRun,
  table: bonusRunPeople,
  permissions: {
    read: p['settlements.bonus.read'],
    create: p['settlements.bonus.prepare'],
    update: p['settlements.bonus.prepare'],
    delete: p['settlements.bonus.prepare'],
  },
  scope: { department: bonusRunPeople.departmentId, subject: bonusRunPeople.personId },
});

export const accrualsResource = defineResource({
  type: AUDIT.gratuity,
  table: gratuityAccruals,
  permissions: {
    read: p['settlements.gratuity.read'],
    create: p['settlements.gratuity.accrue'],
    update: p['settlements.gratuity.accrue'],
    delete: p['settlements.gratuity.accrue'],
  },
  scope: { entity: gratuityAccruals.legalEntityId },
});
