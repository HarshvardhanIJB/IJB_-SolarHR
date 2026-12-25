import { hashMergeData, type MergeData } from '@solarhr/core/templates';
import { and, asc, eq, inArray } from '@solarhr/db/orm';
import {
  documents,
  onboardingItems,
  onboardingKitRenders,
  onboardingKitStates,
  orgs,
  signingRequests,
  users,
} from '@solarhr/db';
import { businessDate } from '@solarhr/core';
import { sessionToday, type CaseAccess } from '../context';
import { caseFacts } from '../cases';
import { BUILTIN_ANSWERS, answerInfo, fullAskedBy } from './answers';
import { loadKit, type LoadedKit } from './definitions';
import { loadKitData } from './data';
import { signatureSlots, type FormDefinition, type Party, type SignatureSlot } from './model';
import {
  changedLabels,
  changedSince,
  fingerprintOf,
  printedOf,
  refsOf,
  type Printed,
} from './printed';
import { type ChecklistState, type KitData, type SignatureMark, printDate } from './render';
import { approvedFullOf, identitiesOf } from './reveals';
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
  /** As the form defines it, except that a form signed only on paper says so on every box. */
  slot: SignatureSlot;
  /** False for a box of the return line while nobody is leaving: it cannot be signed yet. */
  due: boolean;
  state: SlotState;
  render: RenderRow | null;
  mark: SignatureMark | undefined;
  /** Who had signed and when, kept while the signature no longer counts. */
  signedBy: { name: string; on: string } | null;
  /** What changed since the page was made, when it is stale. */
  changed: string[];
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
  /** Names what the joiner's page would show now: HR compares it with a scan. */
  fingerprint: string;
  /** What HR's tick is bound to: the fingerprint and the copy under each signature. */
  seal: string;
  /** The identity numbers this form may print in full (asked by the form and approved). */
  inFull: ReadonlySet<string>;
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

const tablesOf = (form: FormDefinition) => form.blocks.filter((b) => b.kind === 'table');

/** The boxes a scan the joiner filed themself can fill: ink of theirs and of their witnesses. */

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
  const data = await loadKitData(access, { full: SEALED, answers: loaded.kit.answers });
  // The only pay condition a rule can ask is the case's own ESI fact, whose limit is the rule pack's.
  const ctx: RuleContext = { facts: caseFacts(access.row), values: data.values };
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
  const requests = requestIds.length
    ? await tx.select().from(signingRequests).where(inArray(signingRequests.id, requestIds))
    : [];
  const requestOf = new Map(requests.map((r) => [r.id, r]));
  // Signed on the platform's own signing page rather than ours: the request says so.
  const signerIds = renders.flatMap((r) => (r.signerUserId ? [r.signerUserId] : []));
  const signerNames = new Map(
    signerIds.length
      ? (
          await tx
            .select({ id: users.id, name: users.name })
            .from(users)
            .where(inArray(users.id, signerIds))
        ).map((u) => [u.id, u.name])
      : [],
  );
  const documentIds = renders.flatMap((r) => (r.documentId ? [r.documentId] : []));
  const versionOf = new Map(
    documentIds.length
      ? (
          await tx
            .select({ id: documents.id, version: documents.currentVersionId })
            .from(documents)
            .where(inArray(documents.id, documentIds))
        ).map((d) => [d.id, d.version])
      : [],
  );
  const approved = await approvedFullOf(tx, orgId, identitiesOf(loaded));
  const now = Date.now();
  const [org] = await tx.select({ zone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  const dateOf = (at: Date) => businessDate(org?.zone ?? 'Asia/Kolkata', at);

  const standings = loaded.forms.map((form): FormStanding => {
    const applies = ruleApplicability(form.appliesWhen, ctx);
    const state = states.find((s) => s.formCode === form.code) ?? null;
    const mine = renders.filter((r) => r.formCode === form.code);
    const pages = new Map<string, Printed>();
    const current = (party: Party, atExit = false) => {
      const key = `${party}${atExit ? '@exit' : ''}`;
      let page = pages.get(key);
      if (!page) {
        page = printedOf(loaded, data, form, party, atExit);
        pages.set(key, page);
      }
      return page;
    };
    const changesOf = (render: RenderRow, party: Party, signed: boolean, atExit = false) =>
      changedSince(loaded, render.printed, current(party, atExit), party, signed);
    const scans = mine.filter((r) => r.purpose === 'paper');
    // A scan filed for one box is that box's alone (the return line, after HR's check); the others
    // are of the joining form.
    const whole = scans.filter((r) => !r.slot);
    const filed = whole.filter((r) => r.recordedBy !== access.row.candidateUserId).at(-1);
    const own = whole.filter((r) => r.recordedBy === access.row.candidateUserId).at(-1);

    const leaving = Boolean(data.values['exit.assetsReturned']);
    const slots = signatureSlots(form).map((definition): SlotStanding => {
      const slot: SignatureSlot =
        form.signing === 'paper' ? { ...definition, how: 'paper' } : definition;
      // A scan carries ink: never a box signed only online. A scan the joiner filed themself
      // stands for their own box and nobody else's: not an office signer's, not a witness's.
      const returned = slot.atExit ? scans.filter((r) => r.slot === slot.id).at(-1) : undefined;
      const usable =
        slot.how === 'online'
          ? []
          : (slot.party === 'joiner' ? [returned, filed, own] : [returned, filed]).filter(
              (r): r is RenderRow =>
                r !== undefined &&
                // A sheet scanned at joining has a blank return line: nobody has signed it yet.
                (!slot.atExit || 'exit.assetsReturned' in r.printed),
            );
      const stillGood = (r: RenderRow) =>
        (r === returned ? changesOf(r, slot.party, true, true) : changesOf(r, 'joiner', true))
          .length === 0;
      const online = mine.filter((r) => r.purpose === 'sign' && r.slot === slot.id).at(-1);
      // Signed online and still good: the joiner's own upload does not take its place, only a scan
      // HR accepted. An office signer's box counts only what was signed through the kit, which
      // checks on the day that they still hold the part.
      const officeParty = slot.party !== 'joiner' && slot.party !== 'witness';
      const signedOnline =
        online !== undefined &&
        (online.signState !== 'unsigned' ||
          (!officeParty && requestOf.get(online.signingRequestId ?? '')?.status === 'completed')) &&
        changesOf(online, slot.party, true, Boolean(slot.atExit)).length === 0;
      const scan =
        usable.find((r) => r !== own && stillGood(r)) ??
        (signedOnline ? undefined : usable.find(stillGood));
      const render = scan ?? online ?? usable[0] ?? null;

      let slotState: SlotState = 'open';
      let changed: string[] = [];
      let signedAt: Date | null = null;
      let signedName = render?.signedName ?? '';
      const request = render?.signingRequestId ? requestOf.get(render.signingRequestId) : undefined;
      if (render) {
        // A scan of one box (the return line) is compared as that box, not as the joining form.
        const wholeForm = render.purpose === 'paper' && !render.slot;
        const party: Party = wholeForm ? 'joiner' : slot.party;
        if (render.signState !== 'unsigned') signedAt = render.signedAt;
        else if (request?.status === 'completed' && !officeParty) {
          signedAt = request.completedAt;
          signedName = signerNames.get(render.signerUserId ?? '') ?? '';
        }
        changed = changesOf(render, party, signedAt !== null, !wholeForm && Boolean(slot.atExit));
        if (changed.length > 0) slotState = 'stale';
        else if (signedAt) slotState = render.signState === 'paper' ? 'paper' : 'signed';
        else if (render.renderState === 'failed') slotState = 'failed';
        // A request that was declined, taken back or has run out leaves the box to be asked again.
        else if (request && (request.status !== 'pending' || request.expiresAt.getTime() <= now))
          slotState = 'open';
        else slotState = render.renderState === 'ready' ? 'ready' : 'preparing';
      }
      const signed = slotState === 'signed' || slotState === 'paper';
      return {
        slot,
        // A box of the return line waits for the exit clearance the assets module reports.
        due: !slot.atExit || leaving,
        state: slotState,
        render,
        changed: changedLabels(loaded, changed),
        signedBy: signedAt ? { name: signedName, on: dateOf(signedAt) } : null,
        mark:
          signed && signedAt
            ? {
                name: signedName,
                on: dateOf(signedAt),
                how: slotState === 'paper' ? 'paper' : 'online',
                reference: request?.reference ?? null,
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

    const fingerprint = fingerprintOf(current('joiner'));
    // The return line is signed long after joining: it neither holds the form open nor undoes it.
    const joining = slots.filter((s) => !s.slot.atExit);
    const signedAll = joining.every((s) => s.state === 'signed' || s.state === 'paper');
    // HR's tick covers what was on the page, every signature under it and the very copies those
    // are on, and falls with any of them.
    const seal = hashMergeData({
      page: fingerprint,
      copies: joining
        .map((x) => {
          const version = x.render?.documentId ? versionOf.get(x.render.documentId) : null;
          return `${x.slot.id}=${x.render?.id ?? ''}:${version ?? ''}`;
        })
        .join(','),
    } as MergeData);
    const verified =
      state?.verifiedAt != null && state.verifiedHash === seal && signedAll && unique.length === 0;
    return {
      form,
      applies,
      missing: unique,
      slots,
      checklist,
      state,
      verified,
      fingerprint,
      seal,
      inFull: new Set(fullAskedBy(form).filter((ref) => approved.get(form.code)?.has(ref))),
      status: formStatusOf({
        applies,
        missing: unique,
        slots: joining.map((s) => ({
          party: s.slot.party,
          signed: s.state === 'signed' || s.state === 'paper',
        })),
        verified,
      }),
    };
  });
  return { ...loaded, data, items, renders, standings };
}
