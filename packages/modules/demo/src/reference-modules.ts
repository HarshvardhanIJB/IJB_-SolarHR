import type { ReferenceData } from '@solarhr/core';
import { coreReference } from '@solarhr/core/reference-data';
import { reference as assets } from '@solarhr/module-assets/reference';
import { reference as automation } from '@solarhr/module-automation/reference';
import { reference as attendance } from '@solarhr/module-attendance/reference';
import { reference as backup } from '@solarhr/module-backup/reference';
import { reference as benefits } from '@solarhr/module-benefits/reference';
import { reference as compensation } from '@solarhr/module-compensation/reference';
import { reference as engagement } from '@solarhr/module-engagement/reference';
import { reference as expenses } from '@solarhr/module-expenses/reference';
import { reference as goLive } from '@solarhr/module-go-live/reference';
import { reference as helpdesk } from '@solarhr/module-helpdesk/reference';
import { reference as incentives } from '@solarhr/module-incentives/reference';
import { reference as joining } from '@solarhr/module-joining/reference';
import { reference as leave } from '@solarhr/module-leave/reference';
import { reference as loans } from '@solarhr/module-loans/reference';
import { reference as movements } from '@solarhr/module-movements/reference';
import { reference as offboarding } from '@solarhr/module-offboarding/reference';
import { reference as offers } from '@solarhr/module-offers/reference';
import { reference as onboarding } from '@solarhr/module-onboarding/reference';
import { reference as openingPay } from '@solarhr/module-opening-pay/reference';
import { reference as payrollOutputs } from '@solarhr/module-payroll-outputs/reference';
import { reference as payrollRun } from '@solarhr/module-payroll-run/reference';
import { reference as people } from '@solarhr/module-people/reference';
import { reference as performance } from '@solarhr/module-performance/reference';
import { reference as learning } from '@solarhr/module-learning/reference';
import { reference as periodClose } from '@solarhr/module-period-close/reference';
import { reference as pettyCash } from '@solarhr/module-petty-cash/reference';
import { reference as recruitment } from '@solarhr/module-recruitment/reference';
import { reference as reports } from '@solarhr/module-reports/reference';
import { reference as rules } from '@solarhr/module-rules/reference';
import { reference as settlements } from '@solarhr/module-settlements/reference';
import { reference as statutory } from '@solarhr/module-statutory/reference';
import { reference as taxDeclarations } from '@solarhr/module-tax-declarations/reference';
import { reference as timesheets } from '@solarhr/module-timesheets/reference';
import { reference as travel } from '@solarhr/module-travel/reference';
import { reference as vault } from '@solarhr/module-vault/reference';

/**
 * Every module's reference data, in the order of the root `db:seed` script (a test keeps the two
 * equal): a real site's release and its setup screen apply exactly this list. A new module adds its
 * `./reference` export here and its seed to `db:seed`, at the same place.
 */
export const REFERENCE_MODULES: readonly { package: string; reference: ReferenceData }[] = [
  { package: '@solarhr/core', reference: coreReference },
  { package: '@solarhr/module-rules', reference: rules },
  { package: '@solarhr/module-recruitment', reference: recruitment },
  { package: '@solarhr/module-compensation', reference: compensation },
  { package: '@solarhr/module-attendance', reference: attendance },
  { package: '@solarhr/module-leave', reference: leave },
  { package: '@solarhr/module-offers', reference: offers },
  { package: '@solarhr/module-period-close', reference: periodClose },
  { package: '@solarhr/module-payroll-run', reference: payrollRun },
  { package: '@solarhr/module-payroll-outputs', reference: payrollOutputs },
  { package: '@solarhr/module-statutory', reference: statutory },
  { package: '@solarhr/module-expenses', reference: expenses },
  { package: '@solarhr/module-loans', reference: loans },
  { package: '@solarhr/module-incentives', reference: incentives },
  { package: '@solarhr/module-tax-declarations', reference: taxDeclarations },
  { package: '@solarhr/module-opening-pay', reference: openingPay },
  { package: '@solarhr/module-travel', reference: travel },
  { package: '@solarhr/module-settlements', reference: settlements },
  { package: '@solarhr/module-onboarding', reference: onboarding },
  { package: '@solarhr/module-joining', reference: joining },
  { package: '@solarhr/module-assets', reference: assets },
  { package: '@solarhr/module-people', reference: people },
  { package: '@solarhr/module-movements', reference: movements },
  { package: '@solarhr/module-offboarding', reference: offboarding },
  { package: '@solarhr/module-performance', reference: performance },
  { package: '@solarhr/module-helpdesk', reference: helpdesk },
  { package: '@solarhr/module-backup', reference: backup },
  { package: '@solarhr/module-go-live', reference: goLive },
  { package: '@solarhr/module-timesheets', reference: timesheets },
  { package: '@solarhr/module-petty-cash', reference: pettyCash },
  { package: '@solarhr/module-benefits', reference: benefits },
  { package: '@solarhr/module-engagement', reference: engagement },
  { package: '@solarhr/module-learning', reference: learning },
  { package: '@solarhr/module-reports', reference: reports },
  { package: '@solarhr/module-vault', reference: vault },
  { package: '@solarhr/module-automation', reference: automation },
];

export const referenceModules = (): ReferenceData[] => REFERENCE_MODULES.map((m) => m.reference);
