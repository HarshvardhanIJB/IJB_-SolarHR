import { NotFoundError } from '@solarhr/core';
import type { FormKind } from '@solarhr/db';
import type { CaseAccess } from './context';
import { getItem, IncompleteError, moveItem } from './items';
import { refreshForms } from './form-state';
import { refreshKitSections } from './kit/statutory';
import { basicSections } from './sections-basic';
import { formSections } from './sections-forms';
import { miscSections } from './sections-misc';
import { sealedSections } from './sections-sealed';
import type { SectionModule } from './section-types';
import { SECTION_KEYS, type SectionKey } from './steps';

/*
 * One door to every section: read it, write it, send it. The sections themselves are in the
 * `sections-*.ts` files; this file only knows which is which and what "send" means: nothing is sent
 * while something is missing, the sealed drafts and forms are applied in the same transaction, and
 * the item moves to the status the pure state file says.
 */

const modules: Record<SectionKey, SectionModule> = {
  ...basicSections,
  ...sealedSections,
  ...miscSections,
  ...formSections,
} as Record<SectionKey, SectionModule>;

export const isSectionKey = (key: string): key is SectionKey =>
  (SECTION_KEYS as readonly string[]).includes(key);

function moduleOf(key: string): SectionModule {
  if (!isSectionKey(key)) throw new NotFoundError();
  return modules[key];
}

export const isFormSection = (key: string): key is FormKind => key in formSections;

export interface SectionView {
  key: SectionKey;
  status: string;
  /** The note HR left when the item was sent back, until it is sent again. */
  returnReason: string | null;
  /** Whether HR typed it in for the candidate. */
  enteredVia: string | null;
  problems: string[];
  data: unknown;
}

export async function readSection(access: CaseAccess, key: string): Promise<SectionView> {
  const section = moduleOf(key);
  const item = await getItem(access, key);
  return {
    key: key as SectionKey,
    status: item.status,
    returnReason: item.returnReason,
    enteredVia: item.enteredVia,
    problems: await section.problems(access),
    data: await section.read(access),
  };
}

/** Writes a section. An item that was accepted is locked (HR reopens it first). */
export async function saveSection(access: CaseAccess, key: string, input: unknown): Promise<void> {
  const section = moduleOf(key);
  await getItem(access, key); // the case has this section
  await section.save(access, input);
  // What the forms say may have changed with it.
  if (!isFormSection(key)) await refreshForms(access);
  await refreshKitSections(access);
}

/**
 * Sends a section for checking. Refused while something is missing. A recorded item that HR does not
 * decide (a consent) is accepted at once when the candidate sends it; when HR typed it in, it still
 * waits for someone else, like everything else HR enters.
 */
export async function submitSection(access: CaseAccess, key: string): Promise<string> {
  const section = moduleOf(key);
  const item = await getItem(access, key, true);
  const problems = await section.problems(access);
  if (problems.length > 0) throw new IncompleteError(problems);
  await section.onSubmit?.(access);
  return moveItem(access, item, {
    action: 'submit',
    forceReview: access.via === 'hr',
  });
}
