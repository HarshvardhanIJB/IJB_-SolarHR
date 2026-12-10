import {
  defaultCandidateStatus,
  stageKinds,
  type StageKind,
} from '@solarhr/module-recruitment/client';

/*
 * Settings forms prefilled from the server. Until the organisation's saved values have loaded
 * (still loading, or the request failed), a form shows nothing to edit and has nothing to save: a
 * default must never stand in for a saved value, or Save would write it over the saved one.
 */

export type StatusLabels = Record<StageKind, string>;

/** Candidate status labels to show and save: the saved ones with the person's changes on top. */
export function candidateStatusForm(
  saved: Partial<StatusLabels> | undefined,
  edits: Partial<StatusLabels>,
): StatusLabels | null {
  if (!saved) return null;
  return Object.fromEntries(
    stageKinds.map((k) => [k, edits[k] ?? saved[k] ?? defaultCandidateStatus[k]]),
  ) as StatusLabels;
}

/** A new stage set starts as the default only when the loaded list holds none (saving one demotes the current default). */
export function isFirstStageSet(list: { templates: unknown[] } | undefined): boolean {
  return list !== undefined && list.templates.length === 0;
}

/** The organisation-wide number of references: the saved one, or the person's change. */
export function referencesOrganisation(
  settings: { organisation: number } | undefined,
  edit: string | null,
): string | null {
  if (!settings) return null;
  return edit ?? String(settings.organisation);
}
