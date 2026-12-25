import { hashMergeData, type MergeData } from '@solarhr/core/templates';
import { ROW_SOURCES, answerInfo } from './answers';
import type { LoadedKit } from './definitions';
import type { FormDefinition, Party } from './model';
import { EXIT_REFS, blockRefs, partBlocks, type KitData } from './render';

/*
 * What a signature is bound to. Every page keeps, for each thing it shows, a keyed hash of its value
 * on the day it was made: the form's revision, its wording, each answer and each line of the record's
 * lists. A later read compares them, so a signature stops counting when an answer changes and the
 * screen can name what changed. Nothing here can be turned back into a value.
 */

export type Printed = Record<string, string>;

/** The form's revision: a new one asks for new signatures. */
const REVISION = '#revision';
/** The whole definition: only a page not yet signed is remade when the wording changes. */
const WORDING = '#form';
/** On an office signer's sheet: what the joiner had said when they signed their own part. */
const JOINER = '#joiner';

/** Who the sheet is about; printed at the head of every office part. */
const IDENTIFICATION = ['person.fullName', 'job.employeeCode'];

const hashOf = (value: string) => hashMergeData({ v: value } as MergeData);

export const refsOf = (form: Pick<FormDefinition, 'blocks'>): string[] => [
  ...new Set(form.blocks.flatMap(blockRefs)),
];

/** The lists of the record a form prints that are the joiner's own to change. */
const joinerLists = (form: FormDefinition): string[] => [
  ...new Set(
    form.blocks.flatMap((b) =>
      b.kind === 'table' && b.source && ROW_SOURCES[b.source] && b.source !== 'assets'
        ? [b.source]
        : [],
    ),
  ),
];

/** The joiner's own answers and lists on a form: a blank one counts, so filling it later is seen. */
function joinerEntries(kit: LoadedKit, data: KitData, form: FormDefinition): Printed {
  const out: Printed = {};
  for (const ref of refsOf(form)) {
    const info = answerInfo(ref, kit.kit.answers);
    if (!info || info.by !== 'joiner') continue;
    if (info.perRow) {
      for (const [key, value] of Object.entries(data.values)) {
        if (value !== null && key.startsWith(`${ref}#`)) out[key] = hashOf(value);
      }
    } else {
      out[ref] = hashOf(data.values[ref] ?? '');
    }
  }
  for (const source of joinerLists(form)) {
    for (const row of data.rows[source] ?? []) {
      const fields: Record<string, string | null> = { ...row.fields, ...row.sealed };
      // An age moves on a birthday; the date of birth beside it is what was signed.
      delete fields.age;
      out[`${source}#${row.key}`] = hashOf(JSON.stringify(fields));
    }
  }
  return out;
}

/** Values somebody else gives: bound once they are on the page, not while their box is blank. */
function filledEntries(data: KitData, refs: readonly string[]): Printed {
  const out: Printed = {};
  for (const ref of refs) {
    if (ref === 'kit.today') continue;
    const value = data.values[ref];
    if (value) out[ref] = hashOf(value);
    for (const [key, row] of Object.entries(data.values)) {
      if (row && key.startsWith(`${ref}#`)) out[key] = hashOf(row);
    }
  }
  return out;
}

/** What the page made for this signer shows. A witness attests the joiner's page. */
export function printedOf(
  kit: LoadedKit,
  data: KitData,
  form: FormDefinition,
  party: Party,
  atExit = false,
): Printed {
  const head: Printed = {
    [REVISION]: hashOf(form.revision ?? ''),
    [WORDING]: hashOf(JSON.stringify(form)),
  };
  const joiner = joinerEntries(kit, data, form);
  if (party === 'joiner' || party === 'witness') {
    const others = refsOf(form).filter((ref) => answerInfo(ref, kit.kit.answers)?.by !== 'joiner');
    return { ...head, ...filledEntries(data, others), ...joiner };
  }
  const mine = atExit
    ? [...EXIT_REFS]
    : [
        ...new Set(partBlocks(form, party, kit.kit.answers).flatMap((block) => blockRefs(block))),
      ].filter((ref) => answerInfo(ref, kit.kit.answers)?.by === party);
  return {
    ...head,
    ...filledEntries(data, [...IDENTIFICATION, ...mine]),
    [JOINER]: fingerprintOf(joiner),
  };
}

/** One short name for everything a page shows, printed beside its code and revision. */
export function fingerprintOf(printed: Printed): string {
  const stable = Object.entries(printed)
    .filter(([key]) => key !== WORDING)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return hashMergeData(Object.fromEntries(stable) as MergeData);
}

export const shortFingerprint = (fingerprint: string): string =>
  fingerprint.slice(0, 12).toUpperCase();

/**
 * The keys that differ between a page and the record now. A key the page lacks counts only when it is
 * a line or an answer the signer's side has since added. `signed` pages ignore a change of wording.
 */
export function changedSince(
  kit: LoadedKit,
  stored: Printed,
  current: Printed,
  party: Party,
  signed: boolean,
): string[] {
  const out: string[] = [];
  for (const [key, hash] of Object.entries(stored)) {
    if (signed && key === WORDING) continue;
    if (current[key] !== hash) out.push(key);
  }
  const owner = party === 'witness' ? 'joiner' : party;
  for (const key of Object.keys(current)) {
    if (key in stored || !key.includes('#') || key.startsWith('#')) continue;
    const ref = key.slice(0, key.indexOf('#'));
    const by = ref in ROW_SOURCES ? 'joiner' : answerInfo(ref, kit.kit.answers)?.by;
    if (by === owner) out.push(key);
  }
  return out;
}

/** The words for what changed, as the screen lists them. */
export function changedLabels(kit: LoadedKit, keys: readonly string[]): string[] {
  const label = (key: string): string => {
    if (key === REVISION) return 'The revision of the form';
    if (key === WORDING) return 'The wording of the form';
    if (key === JOINER) return 'The joiner’s answers';
    const ref = key.split('#')[0]!;
    return ROW_SOURCES[ref]?.label ?? answerInfo(ref, kit.kit.answers)?.label ?? ref;
  };
  return [...new Set(keys.map(label))];
}
