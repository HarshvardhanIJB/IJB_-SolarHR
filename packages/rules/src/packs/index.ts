/**
 * @solarhr/rules/packs — the statutory rule packs seeded by WP-31 (salaried staff only).
 *
 * Data format: TypeScript modules, not JSON. Each value is written next to its provenance
 * (sources, confidence, what the reviewer must confirm), which the strict `solarhr.rules/1`
 * version schema cannot hold; the modules are type-checked and the engine validates them in
 * tests. `statutoryBundleJson()` produces the `solarhr.rules/1` bundle for import (WP-06).
 *
 * EVERY VERSION IS UNVERIFIED (`verified: false`). Status is `approved` so a live RuleBook
 * resolves it; payroll must refuse to lock while a pack it used is unverified.
 */
import { RuleBook } from '../book';
import { afterExitPaymentsPack, afterExitPaymentsVersions } from './after-exit';
import type { PackDefinition, RuleVersion } from '../model';
import { serializeBundle } from '../serialize';
import { bonusPack, bonusVersions, gratuityPack, gratuityVersions } from './bonus-gratuity';
import {
  statutoryCalendarPack,
  statutoryCalendarVersions,
  tdsCalendarPack,
  tdsCalendarVersions,
} from './calendars';
import { esiPack, esiVersions } from './esi';
import { holidayWorkPack, holidayWorkVersions } from './holiday-work';
import { incomeTaxPack, incomeTaxVersions } from './income-tax';
import { lwfPack, lwfVersions } from './lwf';
import { minimumWagePack, minimumWageVersions } from './minimum-wage';
import { pfPack, pfVersions } from './pf';
import { professionalTaxPack, professionalTaxVersions } from './professional-tax';
import type { ProvenanceIndex } from './provenance';
import { regimeSelectorVersions } from './regimes';
import type { Seeded } from './seed';
import { separationTaxPack, separationTaxVersions } from './separation-tax';
import { wagePaymentPack, wagePaymentVersions } from './wage-payment';
import { statutoryOvertimePack, statutoryOvertimeVersions } from './statutory-overtime';
import { workerProtectionPack, workerProtectionVersions } from './worker-protection';
import {
  wagesDefinitionPack,
  wagesDefinitionPackBeforeWp37,
  wagesDefinitionVersions,
} from './wages-definition';
import {
  leaveStatutoryPack,
  leaveStatutoryVersions,
  workingHoursPack,
  workingHoursVersions,
} from './working-time';

export * from './provenance';
export {
  BASELINE,
  CODES_IN_FORCE,
  SEEDED_STATES,
  STATE_NAMES,
  paise,
  seed,
  sourceSummary,
  versionId,
  type Seeded,
  type SeededState,
  type SeedInput,
} from './seed';
export { TERMINAL_BENEFITS_CATEGORY, WAGE_CATEGORY_VARIABLES } from './wages-definition';
export { CODE_TEXT_PACKS, REGIME_AWARE_PACKS, STATE_GOVERNED_PACKS } from './regimes';
export { ENGINE_GAPS, OPEN_QUESTIONS, renderSignoff, payrollBlockers } from './signoff';

/**
 * The nineteen statutory packs, in catalogue order (WP-37 added `separation_tax`, WP-39
 * `after_exit_payments`, the overtime classes `worker_protection`, the overtime comparison
 * `statutory_overtime`).
 */
export const STATUTORY_PACKS: readonly PackDefinition[] = [
  wagesDefinitionPack,
  pfPack,
  esiPack,
  professionalTaxPack,
  lwfPack,
  minimumWagePack,
  workingHoursPack,
  leaveStatutoryPack,
  holidayWorkPack,
  bonusPack,
  gratuityPack,
  incomeTaxPack,
  tdsCalendarPack,
  statutoryCalendarPack,
  wagePaymentPack,
  separationTaxPack,
  afterExitPaymentsPack,
  workerProtectionPack,
  statutoryOvertimePack,
];

export const STATUTORY_SEEDS: readonly Seeded[] = [
  ...wagesDefinitionVersions,
  ...pfVersions,
  ...esiVersions,
  ...professionalTaxVersions,
  ...lwfVersions,
  ...minimumWageVersions,
  ...workingHoursVersions,
  ...leaveStatutoryVersions,
  ...holidayWorkVersions,
  ...bonusVersions,
  ...gratuityVersions,
  ...incomeTaxVersions,
  ...tdsCalendarVersions,
  ...statutoryCalendarVersions,
  ...wagePaymentVersions,
  ...separationTaxVersions,
  ...afterExitPaymentsVersions,
  ...workerProtectionVersions,
  ...statutoryOvertimeVersions,
  ...regimeSelectorVersions,
];

export const STATUTORY_VERSIONS: readonly RuleVersion[] = STATUTORY_SEEDS.map((s) => s.version);

export const STATUTORY_PROVENANCE: ProvenanceIndex = Object.fromEntries(
  STATUTORY_SEEDS.map((s) => [s.version.id, s.provenance]),
);

/**
 * Earlier shipped definitions of a pack, by key: a stored definition still identical to one of them
 * may be upgraded to the current one by the rules seed (anything else is left alone).
 */
export const SUPERSEDED_PACK_DEFINITIONS: Readonly<Record<string, readonly PackDefinition[]>> = {
  wages_definition: [wagesDefinitionPackBeforeWp37],
};

/** Live book of the seeded statutory packs (validates everything; throws on any problem). */
export function statutoryBook(): RuleBook {
  return RuleBook.create({ packs: STATUTORY_PACKS, versions: STATUTORY_VERSIONS });
}

/** The seeded data as a `solarhr.rules/1` bundle (stable JSON) for import. */
export function statutoryBundleJson(): string {
  return serializeBundle(STATUTORY_PACKS, STATUTORY_VERSIONS);
}
