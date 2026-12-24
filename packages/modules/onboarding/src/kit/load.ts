import { and, asc, eq, inArray } from '@solarhr/db/orm';
import {
  onboardingItems,
  onboardingKitRenders,
  onboardingKitStates,
  orgs,
  signingRequests,
} from '@solarhr/db';
import { businessDate } from '@solarhr/core';
import { hashMergeData, type MergeData } from '@solarhr/core/templates';
import { offeredGrossAtMost } from '@solarhr/module-offers';
import { trustedSession, sessionToday, type CaseAccess } from '../context';
import { caseFacts } from '../cases';
import { BUILTIN_ANSWERS, ROW_SOURCES, answerInfo } from './answers';
import { loadKit, type LoadedKit } from './definitions';
import { loadKitData } from './data';
import {
  signatureSlots,
  type KitChecklistRow,
  type FormDefinition,
  type Party,
  type Rule,
  type SignatureSlot,
} from './model';
import {
  blockRefs,
  type ChecklistState,
  type KitData,
  type SignatureMark,
  printDate,
} from './render';
import { formStatusOf, ruleApplicability, type KitFormStatus, type RuleContext } from './status';
import type { Applicability } from '../applicability';

/*
 * One case read against the company's kit: which forms apply, what is missing and from whom, who has
 * signed, and whether a signature still covers what the record says. Everything here is derived at
 * each read; the only stored facts are the signatures, the scans and HR's ticks. The data holds
 * sealed numbers in full (a signature must notice a changed account), so it never leaves the server:
 * callers hand out views, never this.
 */

export type RenderRow = typeof onboardingKitRenders.$inferSelect;
export type StateRow = typeof onboardingKitStates.$inferSelect;
type ItemRow = typeof onboardingItems.$inferSelect;

export interface Missing {
  kind: 'answer' | 'section' | 'document';
  key: string;
  label: string;
  by: Party | 'company';
}

export type SlotState =
  | 'signed'
  | 'paper'
  /** The page is being made. */
  | 'preparing'
  /** Waiting for the signature. */
  | 'ready'
  | 'failed'
  /** Signed or made before the answers changed. */
  | 'stale'
  | 'open';

export interface SlotStanding {
  slot: SignatureSlot;
  state: SlotState;
  render: RenderRow | null;
  mark: SignatureMark | undefined;
}

export interface FormStanding {
  form: FormDefinition;
  applies: Applicability;
  status: KitFormStatus;
  missing: Missing[];
  slots: SlotStanding[];
  checklist: Record<string, ChecklistState | undefined>;
  state: StateRow | null;
  verified: boolean;
}

export interface CaseKit extends LoadedKit {
  data: KitData;
  items: ItemRow[];
  renders: RenderRow[];
  standings: FormStanding[];
}

const SEALED: ReadonlySet<string> = new Set([
  ...BUILTIN_ANSWERS.filter((a) => a.secret).map((a) => a.key),
  'tax.heads',
]);

/** The list of the record each section fills. */
const SOURCE_SECTION: Record<string, string> = {
  emergency: 'emergency',
  family: 'family',
  education: 'education',
  experience: 'experience',
  references: 'references',
  pfNominees: 'pf_nomination',
  pensionFamily: 'pf_nomination',
  gratuityNominees: 'gratuity_nomination',
  esiFamily: 'esi_declaration',
  taxHeads: 'tax',
};

const OPEN_ITEM = new Set(['not_started', 'in_progress', 'rejected']);
const GIVEN_ITEM = new Set(['submitted', 'accepted', 'to_follow']);

export const refsOf = (form: Pick<FormDefinition, 'blocks'>): string[] => [
  ...new Set(form.blocks.flatMap(blockRefs)),
];

const tablesOf = (form: FormDefinition) => form.blocks.filter((b) => b.kind === 'table');

/**
 * A fingerprint of what one party put on a form: their own answers and, for the joiner, the lists of
 * the record the form prints. Company facts (the date, the employee code) are left out, so filling
 * those in later does not undo a signature. Keyed, so a low-entropy value cannot be recovered.
 */
export function partyHash(
  kit: LoadedKit,
  data: KitData,
  form: FormDefinition,
  party: Party,
): string {
  const owner = party === 'witness' ? 'joiner' : party;
  const entries: [string, string | null][] = [];
  for (const ref of refsOf(form)) {
    const info = answerInfo(ref, kit.kit.answers);
    if (!info || info.by !== owner) continue;
    if (info.perRow) {
      for (const [key, value] of Object.entries(data.values)) {
        if (key.startsWith(`${ref}#`)) entries.push([key, value]);
      }
    } else {
      entries.push([ref, data.values[ref] ?? null]);
    }
  }
  if (owner === 'joiner') {
    for (const table of tablesOf(form)) {
      const source = table.kind === 'table' ? table.source : undefined;
      if (!source || !ROW_SOURCES[source] || source === 'assets') continue;
      for (const row of data.rows[source] ?? []) {
        const fields: Record<string, string | null> = { ...row.fields, ...row.sealed };
        // An age moves on a birthday; the date of birth beside it is what was signed.
        delete fields.age;
        entries.push([`${source}#${row.key}`, JSON.stringify(fields)]);
      }
    }
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return hashMergeData(Object.fromEntries(entries) as MergeData);
}

async function ruleContext(
  access: CaseAccess,
  kit: LoadedKit,
  data: KitData,
): Promise<RuleContext> {
  const rules: Rule[] = kit.forms.flatMap((f) => [
    ...(f.appliesWhen ?? []),
    ...f.blocks.flatMap((b) =>
      b.kind === 'checklist' ? b.rows.flatMap((r: KitChecklistRow) => r.appliesWhen ?? []) : [],
    ),
  ]);
  const payAtMost: Record<string, boolean | undefined> = {};
  const trusted = trustedSession(access.s);
  for (const rule of rules) {
    if (rule.fact !== 'payAtMost' || rule.value in payAtMost) continue;
    payAtMost[rule.value] = await offeredGrossAtMost(
      trusted,
      access.row.applicationId,
      BigInt(rule.value),
    );
  }
  return { facts: caseFacts(access.row), values: data.values, payAtMost };
}

export interface LoadCaseOptions {
  /** A kit already read, when several cases are walked at once. */
  kit?: LoadedKit;
}

/** The case against the kit, or null for a company with no kit. */
export async function loadCaseKit(
  access: CaseAccess,
  options: LoadCaseOptions = {},
): Promise<CaseKit | null> {
  const orgId = access.s.actor.orgId;
  const tx = access.s.tx;
  const loaded = options.kit ?? (await loadKit(tx, orgId, await sessionToday(access.s)));
  if (!loaded) return null;
  const data = await loadKitData(access, { full: SEALED });
  const ctx = await ruleContext(access, loaded, data);
  const items = await tx
    .select()
    .from(onboardingItems)
    .where(eq(onboardingItems.caseId, access.row.id));
  const renders = await tx
    .select()
    .from(onboardingKitRenders)
    .where(
      and(
        eq(onboardingKitRenders.orgId, orgId),
        eq(onboardingKitRenders.caseId, access.row.id),
        eq(onboardingKitRenders.superseded, false),
      ),
    )
    .orderBy(asc(onboardingKitRenders.createdAt));
  const states = await tx
    .select()
    .from(onboardingKitStates)
    .where(eq(onboardingKitStates.caseId, access.row.id));
  const requestIds = renders.flatMap((r) => (r.signingRequestId ? [r.signingRequestId] : []));
  const references = requestIds.length
    ? await tx
        .select({ id: signingRequests.id, reference: signingRequests.reference })
        .from(signingRequests)
        .where(inArray(signingRequests.id, requestIds))
    : [];
  const referenceOf = new Map(references.map((r) => [r.id, r.reference]));
  const [org] = await tx.select({ zone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  const dateOf = (at: Date) => businessDate(org?.zone ?? 'Asia/Kolkata', at);

  const standings = loaded.forms.map((form): FormStanding => {
    const applies = ruleApplicability(form.appliesWhen, ctx);
    const state = states.find((s) => s.formCode === form.code) ?? null;
    const mine = renders.filter((r) => r.formCode === form.code);
    const hashes = new Map<Party, string>();
    const hashFor = (party: Party) => {
      let hash = hashes.get(party);
      if (!hash) {
        hash = partyHash(loaded, data, form, party);
        hashes.set(party, hash);
      }
      return hash;
    };
    const scan = mine.filter((r) => r.purpose === 'paper').at(-1) ?? null;
    const slots = signatureSlots(form).map((slot): SlotStanding => {
      const online = mine.filter((r) => r.purpose === 'sign' && r.slot === slot.id).at(-1) ?? null;
      const render = scan && scan.dataHash === hashFor('joiner') ? scan : (online ?? scan);
      let slotState: SlotState = 'open';
      if (render) {
        const party: Party = render.purpose === 'paper' ? 'joiner' : slot.party;
        if (render.dataHash !== hashFor(party)) slotState = 'stale';
        else if (render.signState === 'signed') slotState = 'signed';
        else if (render.signState === 'paper') slotState = 'paper';
        else if (render.renderState === 'failed') slotState = 'failed';
        else slotState = render.renderState === 'ready' ? 'ready' : 'preparing';
      }
      const signed = slotState === 'signed' || slotState === 'paper';
      return {
        slot,
        state: slotState,
        render,
        mark:
          signed && render?.signedAt
            ? {
                name: render.signedName ?? '',
                on: dateOf(render.signedAt),
                how: slotState === 'paper' ? 'paper' : 'online',
                reference: render.signingRequestId
                  ? (referenceOf.get(render.signingRequestId) ?? null)
                  : null,
              }
            : undefined,
      };
    });

    // ------------------------------------------------------------------ the checklist and what is missing
    const missing: Missing[] = [];
    const checklist: FormStanding['checklist'] = {};
    for (const block of form.blocks) {
      if (block.kind !== 'checklist') continue;
      for (const row of block.rows) {
        const item = row.document ? items.find((i) => i.key === `doc:${row.document}`) : undefined;
        const manual = state?.checklist[row.key];
        const rowApplies = ruleApplicability(row.appliesWhen, ctx) !== 'not';
        const submitted = item ? GIVEN_ITEM.has(item.status) : (manual?.submitted ?? false);
        const due = item?.status === 'to_follow' ? item.toFollowDue : (manual?.due ?? null);
        checklist[row.key] = {
          applies: rowApplies,
          submitted,
          verified: item ? item.status === 'accepted' : (manual?.verified ?? false),
          remarks:
            [
              manual?.remarks,
              item?.status === 'rejected' ? item.returnReason : null,
              due ? `Due ${printDate(due)}` : null,
            ]
              .filter(Boolean)
              .join('. ') || null,
        };
        if (rowApplies && item?.mandatory && !submitted) {
          missing.push({
            kind: 'document',
            key: row.document!,
            label: row.description,
            by: 'joiner',
          });
        }
      }
    }
    const sections = new Set<string>();
    for (const ref of refsOf(form)) {
      const info = answerInfo(ref, loaded.kit.answers);
      if (!info) continue;
      if (info.section && !data.values[ref] && !data.masked[ref]) sections.add(info.section);
      if (info.by === 'company' || !info.required || info.perRow) continue;
      if (!data.values[ref])
        missing.push({ kind: 'answer', key: ref, label: info.label, by: info.by });
    }
    for (const table of tablesOf(form)) {
      if (table.kind !== 'table') continue;
      if (table.source && SOURCE_SECTION[table.source]) sections.add(SOURCE_SECTION[table.source]!);
      const rowKeys = table.rows?.length
        ? table.rows.map((r) => r.key)
        : (data.rows[table.source ?? ''] ?? []).map((r) => r.key);
      for (const column of table.columns) {
        const info = column.answer ? answerInfo(column.answer, loaded.kit.answers) : null;
        if (!info || !info.required || info.by === 'company') continue;
        const open = info.perRow
          ? rowKeys.some((key) => !data.values[`${info.ref}#${key}`])
          : !data.values[info.ref];
        if (open) missing.push({ kind: 'answer', key: info.ref, label: info.label, by: info.by });
      }
    }
    // A section the case has that was not sent yet: what it holds is not all there.
    for (const key of sections) {
      const item = items.find((i) => i.key === key);
      // The section this form stands for is sent by signing the form, so it cannot hold it back.
      const sentBySigning = key === form.standsFor && item?.status === 'in_progress';
      if (item && OPEN_ITEM.has(item.status) && !sentBySigning)
        missing.push({ kind: 'section', key, label: item.label, by: 'joiner' });
    }
    const unique = missing.filter(
      (m, i) => missing.findIndex((n) => n.kind === m.kind && n.key === m.key) === i,
    );

    const signedHash = `${hashFor('joiner')}:${hashFor('hr')}`;
    const verified = state?.verifiedAt !== null && state?.verifiedHash === signedHash;
    return {
      form,
      applies,
      missing: unique,
      slots,
      checklist,
      state,
      verified,
      status: formStatusOf({
        applies,
        missing: unique,
        slots: slots.map((s) => ({
          party: s.slot.party,
          signed: s.state === 'signed' || s.state === 'paper',
        })),
        verified,
      }),
    };
  });
  return { ...loaded, data, items, renders, standings };
}
