import { and, asc, desc, eq, gte, inArray, isNull, ne, or } from '@solarhr/db/orm';
import {
  employments,
  onboardingCases,
  onboardingKitRenders,
  onboardingKitStates,
  people,
  signingRequests,
  type Database,
} from '@solarhr/db';
import {
  AccessDeniedError,
  hasPermission,
  loadActor,
  NotFoundError,
  systemActor,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import type { DocumentDeps } from '@solarhr/core/documents';
import { cancelSigningRequest } from '@solarhr/core/esign';
import { managerOf, reportsOf } from '@solarhr/module-org';
import {
  candidateAccess,
  delegated,
  DOCUMENT_GRANTS,
  LEAVING_GRANTS,
  onboardingCasesResource,
  requirePermission,
  requireStaff,
  sessionToday,
  staffAccess,
  trustedSession,
  type CaseAccess,
  type CaseRow,
} from '../context';
import type { SignFormInput } from '../forms-service';
import { p } from '../permissions';
import { readOwnAnswers } from './data';
import { loadKit, type LoadedKit } from './definitions';
import { loadCaseKit, type CaseKit, type FormStanding } from './load';
import { signatureSlots, type Party } from './model';
import { partData, renderPartHtml } from './render';
import { fingerprintOf, printedOf, refsOf, shortFingerprint } from './printed';
import { readLeavingPeople } from './sources';
import * as kit from './service';
import type { KitPartSummary, KitPartView, KitViewOrNone } from './views';

/*
 * Who may do what with a kit. The joiner reaches their own case because they own it, checked under
 * their own session. HR comes in through the case in its scope. A manager signs for the joiners of
 * the seats below theirs, a witness for the box HR asked them to sign, and finance, safety and IT by
 * a permission for that part; each of those sees their own part and nothing of the joiner's answers.
 */

// ------------------------------------------------------------------------------------ the joiner

const own = <R>(
  db: Database,
  actor: Actor,
  work: (access: CaseAccess) => Promise<R>,
  lock = false,
) =>
  withScope(db, actor, async (s: ScopedSession) =>
    work(await candidateAccess(s, undefined, { lock })),
  );

export async function getMyKit(db: Database, actor: Actor): Promise<KitViewOrNone> {
  try {
    return await own(db, actor, (access) => kit.kitView(access, 'joiner'));
  } catch (error) {
    if (error instanceof NotFoundError) return { configured: false };
    throw error;
  }
}

export const saveMyKitAnswers = (
  db: Database,
  actor: Actor,
  values: Record<string, string | null>,
) => own(db, actor, (access) => kit.saveAnswers(access, 'joiner', values), true);

export const previewMyKit = (
  db: Database,
  actor: Actor,
  code: string | null,
  deps: DocumentDeps = {},
) => own(db, actor, (access) => kit.previewKit(access, code, deps));

export const printMyKit = (
  db: Database,
  actor: Actor,
  code: string | null,
  deps: DocumentDeps = {},
) => own(db, actor, (access) => kit.requestPrint(access, code, deps), true);

/** A print they asked for, their own signature page, or the scan of their signed form. */
export const getMyKitFile = (
  db: Database,
  actor: Actor,
  renderId: string,
  deps: DocumentDeps = {},
) =>
  own(db, actor, async (access) => {
    const render = await kit.renderOfCase(access, renderId);
    const theirs =
      render.requestedBy === access.userId ||
      render.signerUserId === access.userId ||
      render.purpose === 'paper';
    if (!theirs) throw new NotFoundError();
    return kit.renderFile(access, render, deps);
  });

/** The page under the joiner's own signature on one form, when it counts. */
async function signedCopy(access: CaseAccess, code: string) {
  const loaded = await loadCaseKit(access);
  const slot = loaded?.standings
    .find((x) => x.form.code === code)
    ?.slots.find((x) => x.slot.party === 'joiner' && x.mark);
  if (!slot?.render) throw new NotFoundError();
  return slot.render;
}

/** The signed (or scanned) copy of one form of theirs, if there is one. */
export const getMySignedForm = (
  db: Database,
  actor: Actor,
  code: string,
  deps: DocumentDeps = {},
) => own(db, actor, async (access) => kit.renderFile(access, await signedCopy(access, code), deps));

export const prepareMySignature = (
  db: Database,
  actor: Actor,
  code: string,
  slot: string,
  deps: DocumentDeps = {},
) =>
  own(
    db,
    actor,
    async (access) => {
      const loaded = await loadCaseKit(access);
      const found = loaded?.standings
        .find((s) => s.form.code === code)
        ?.slots.find((s) => s.slot.id === slot);
      if (!found || found.slot.party !== 'joiner') throw new NotFoundError();
      return kit.prepareSignature(access, code, slot, access.userId, deps);
    },
    true,
  );

export const signMyKit = (
  db: Database,
  actor: Actor,
  renderId: string,
  input: SignFormInput,
  deps: DocumentDeps = {},
) => own(db, actor, (access) => kit.signRender(access, renderId, input, deps), true);

export const requestMyKitScan = (
  db: Database,
  actor: Actor,
  code: string,
  file: { fileName: string; mediaType: string; sizeBytes: number },
  deps: DocumentDeps = {},
) => own(db, actor, (access) => kit.requestScanUpload(access, code, file, deps), true);

export const completeMyKitScan = (
  db: Database,
  actor: Actor,
  code: string,
  intentId: string,
  deps: DocumentDeps = {},
) => own(db, actor, (access) => kit.completeScanUpload(access, code, intentId, deps), true);

// ------------------------------------------------------------------------------------ HR

const hr = (s: ScopedSession, caseId: string, permission: string, lock = false) =>
  staffAccess(s, caseId, permission, { lock });

/**
 * HR writing on somebody's case: never their own (a rehired member of HR has a case too), as
 * `partiesFor` keeps every other signer off their own.
 */
async function hrWrite(s: ScopedSession, caseId: string, permission: string) {
  const access = await hr(s, caseId, permission, true);
  const userId = requireStaff(s);
  const [person] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, userId)));
  if (access.row.candidateUserId === userId || (person && access.row.personId === person.id))
    throw new NotFoundError();
  return access;
}

export async function getCaseKit(s: ScopedSession, caseId: string): Promise<KitViewOrNone> {
  return kit.kitView(await hr(s, caseId, p['onboarding.case.read']), 'hr');
}

export async function previewCaseKit(
  s: ScopedSession,
  caseId: string,
  code: string | null,
  deps: DocumentDeps = {},
) {
  return kit.previewKit(await hr(s, caseId, p['onboarding.case.read']), code, deps);
}

/** The printed PDF carries numbers in full where the forms say so: it needs the right to open documents. */
async function documentAccess(s: ScopedSession, caseId: string) {
  requirePermission(s, p['onboarding.document.read']);
  await hr(s, caseId, p['onboarding.document.read']);
  return hr(s, caseId, p['onboarding.case.read'], true);
}

export async function printCaseKit(
  s: ScopedSession,
  caseId: string,
  code: string | null,
  deps: DocumentDeps = {},
) {
  return kit.requestPrint(await documentAccess(s, caseId), code, deps);
}

export async function getCaseKitFile(
  s: ScopedSession,
  caseId: string,
  renderId: string,
  deps: DocumentDeps = {},
) {
  const access = await documentAccess(s, caseId);
  return kit.renderFile(access, await kit.renderOfCase(access, renderId), deps);
}

export async function getCaseSignedForm(
  s: ScopedSession,
  caseId: string,
  code: string,
  deps: DocumentDeps = {},
) {
  const access = await documentAccess(s, caseId);
  return kit.renderFile(access, await signedCopy(access, code), deps);
}

export async function saveCaseKitAnswers(
  s: ScopedSession,
  caseId: string,
  values: Record<string, string | null>,
) {
  return kit.saveAnswers(await hrWrite(s, caseId, p['onboarding.case.manage']), 'hr', values);
}

/** HR signs HR's box. */
export async function prepareCaseSignature(
  s: ScopedSession,
  caseId: string,
  code: string,
  slot: string,
  deps: DocumentDeps = {},
) {
  const access = await hrWrite(s, caseId, p['onboarding.case.manage']);
  const loaded = await loadCaseKit(access);
  const found = loaded?.standings
    .find((f) => f.form.code === code)
    ?.slots.find((x) => x.slot.id === slot);
  if (!found || found.slot.party !== 'hr') throw new NotFoundError();
  return kit.prepareSignature(access, code, slot, access.userId, deps);
}

export async function requestCaseKitScan(
  s: ScopedSession,
  caseId: string,
  code: string,
  file: { fileName: string; mediaType: string; sizeBytes: number },
  deps: DocumentDeps = {},
) {
  return kit.requestScanUpload(
    await hrWrite(s, caseId, p['onboarding.case.manage']),
    code,
    file,
    deps,
  );
}

export async function completeCaseKitScan(
  s: ScopedSession,
  caseId: string,
  code: string,
  intentId: string,
  deps: DocumentDeps = {},
  /** The return line the scan is of, when HR says. */
  slot?: string,
) {
  return kit.completeScanUpload(
    await hrWrite(s, caseId, p['onboarding.case.manage']),
    code,
    intentId,
    deps,
    slot,
  );
}

export async function verifyCaseForm(
  s: ScopedSession,
  caseId: string,
  code: string,
  on: boolean,
  seen?: string,
) {
  return kit.setVerified(await hrWrite(s, caseId, p['onboarding.item.verify']), code, on, seen);
}

export async function setCaseChecklistRow(
  s: ScopedSession,
  caseId: string,
  code: string,
  row: string,
  input: kit.ChecklistInput,
) {
  const ticks = input.submitted !== undefined || input.verified !== undefined;
  const permission = ticks ? p['onboarding.item.verify'] : p['onboarding.case.manage'];
  return kit.setChecklistRow(await hrWrite(s, caseId, permission), code, row, input);
}

export async function setCaseWitness(
  s: ScopedSession,
  caseId: string,
  code: string,
  slot: string,
  userId: string | null,
) {
  return kit.setWitness(await hrWrite(s, caseId, p['onboarding.case.manage']), code, slot, userId);
}

/** Colleagues who can be asked to witness online: names only. */
export async function listWitnessChoices(
  s: ScopedSession,
): Promise<{ userId: string; name: string }[]> {
  requireStaff(s);
  requirePermission(s, p['onboarding.case.manage']);
  return kit.witnessChoices(s);
}

// ------------------------------------------------------------------------------------ other signers

const PART_PERMISSION = {
  finance: p['onboarding.kit.sign_finance'],
  safety: p['onboarding.kit.sign_safety'],
  it: p['onboarding.kit.sign_it'],
} as const;
type PermittedParty = keyof typeof PART_PERMISSION;

interface Signer {
  userId: string;
  personId: string | null;
  /** Every seat under one of theirs: only a joiner of such a seat can have them as manager. */
  below: Set<string>;
  /** Cases in scope for each permitted party the person holds. */
  permitted: Partial<Record<PermittedParty, Set<string>>>;
}

async function signer(s: ScopedSession): Promise<Signer> {
  const userId = requireStaff(s);
  const [person] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, userId)));
  const permitted: Signer['permitted'] = {};
  for (const [party, permission] of Object.entries(PART_PERMISSION)) {
    if (!hasPermission(s.actor, permission)) continue;
    const rows = await s.tx
      .select({ id: onboardingCases.id })
      .from(onboardingCases)
      .where(await s.where(onboardingCasesResource, permission));
    permitted[party as PermittedParty] = new Set(rows.map((r) => r.id));
  }
  const below = new Set<string>();
  if (person) {
    const mine = await s.tx
      .select({ positionId: employments.positionId })
      .from(employments)
      .where(
        and(
          eq(employments.orgId, s.actor.orgId),
          eq(employments.personId, person.id),
          or(isNull(employments.endDate), gte(employments.endDate, await sessionToday(s))),
        ),
      );
    const today = await sessionToday(s);
    for (const seat of mine) {
      const reports = await reportsOf(trustedSession(s), seat.positionId, {
        asOf: today,
        deep: true,
      });
      for (const report of reports) below.add(report.positionId);
    }
  }
  return { userId, personId: person?.id ?? null, below, permitted };
}

/** The parties this person is for one case. */
async function partiesFor(
  s: ScopedSession,
  me: Signer,
  row: CaseRow,
): Promise<{ parties: Party[]; witnessSlots: Set<string> }> {
  const parties: Party[] = [];
  if (row.candidateUserId === me.userId || (me.personId && row.personId === me.personId))
    return { parties, witnessSlots: new Set() };
  for (const [party, cases] of Object.entries(me.permitted)) {
    if (cases.has(row.id)) parties.push(party as Party);
  }
  if (me.below.has(row.positionId)) {
    const { manager } = await managerOf(trustedSession(s), row.positionId, await sessionToday(s));
    if (manager?.holder?.personId === me.personId) parties.push('manager');
  }
  const states = await s.tx
    .select({ code: onboardingKitStates.formCode, witnesses: onboardingKitStates.witnesses })
    .from(onboardingKitStates)
    .where(eq(onboardingKitStates.caseId, row.id));
  const witnessSlots = new Set(
    states.flatMap((state) =>
      Object.entries(state.witnesses)
        .filter(([, id]) => id === me.userId)
        .map(([slot]) => `${state.code}#${slot}`),
    ),
  );
  if (witnessSlots.size > 0) parties.push('witness');
  return { parties, witnessSlots };
}

const partyCase = (s: ScopedSession, row: CaseRow, userId: string): CaseAccess => ({
  row,
  via: 'hr',
  userId,
  s,
  writer: delegated(s, DOCUMENT_GRANTS),
});

/** Whether the form asks anything of this party, for this person. */
function asks(
  loaded: CaseKit,
  standing: FormStanding,
  party: Party,
  witnessSlots: Set<string>,
): boolean {
  if (standing.applies === 'not') return false;
  if (party === 'witness')
    return signatureSlots(standing.form).some((slot) =>
      witnessSlots.has(`${standing.form.code}#${slot.id}`),
    );
  return kit.hasPart(loaded.kit, standing.form, party);
}

const mySlots = (standing: FormStanding, party: Party, witnessSlots: Set<string>) =>
  standing.slots.filter(
    (x) =>
      x.due &&
      x.slot.party === party &&
      (party !== 'witness' || witnessSlots.has(`${standing.form.code}#${x.slot.id}`)),
  );

const waitingFor = (standing: FormStanding, party: Party, witnessSlots: Set<string>) => {
  const slots = mySlots(standing, party, witnessSlots);
  return slots.length > 0
    ? slots.some((x) => x.state !== 'signed' && x.state !== 'paper')
    : standing.missing.some((m) => m.by === party);
};

/** Every form that asks something of the signed-in person in another's case. HR's work is on the case. */
export async function listMyKitParts(s: ScopedSession): Promise<KitPartSummary[]> {
  const me = await signer(s);
  const defined: LoadedKit | null = await loadKit(s.tx, s.actor.orgId, await sessionToday(s));
  if (!defined) return [];
  const witnessed = await s.tx
    .select({ caseId: onboardingKitStates.caseId, witnesses: onboardingKitStates.witnesses })
    .from(onboardingKitStates)
    .where(eq(onboardingKitStates.orgId, s.actor.orgId));
  const mine = new Set<string>([
    ...Object.values(me.permitted).flatMap((cases) => [...cases]),
    ...witnessed.flatMap((w) => (Object.values(w.witnesses).includes(me.userId) ? [w.caseId] : [])),
  ]);
  const seats = [...me.below];
  if (mine.size === 0 && seats.length === 0) return [];
  const theirs = and(
    eq(onboardingCases.orgId, s.actor.orgId),
    ne(onboardingCases.status, 'cancelled'),
    or(
      ...(mine.size > 0 ? [inArray(onboardingCases.id, [...mine])] : []),
      ...(seats.length > 0 ? [inArray(onboardingCases.positionId, seats)] : []),
    ),
  );
  const recent = await s.tx
    .select()
    .from(onboardingCases)
    .where(theirs)
    .orderBy(desc(onboardingCases.joiningDate))
    .limit(200);
  // A person leaving may have joined long ago: their return line must not fall off the list. Only
  // someone who signs a return line asks who is leaving, and only about the cases they sign.
  const atExit = new Set(
    defined.forms.flatMap((form) =>
      signatureSlots(form).flatMap((slot) => (slot.atExit ? [slot.party] : [])),
    ),
  );
  const signs = [...atExit].flatMap((party) => [...(me.permitted[party as PermittedParty] ?? [])]);
  const leaving = signs.length === 0 ? [] : await readLeavingPeople(delegated(s, LEAVING_GRANTS));
  const exiting =
    leaving.length === 0
      ? []
      : await s.tx
          .select()
          .from(onboardingCases)
          .where(
            and(
              theirs,
              inArray(onboardingCases.id, signs),
              inArray(onboardingCases.personId, leaving),
            ),
          );
  const rows = [...new Map([...exiting, ...recent].map((row) => [row.id, row])).values()];
  const out: KitPartSummary[] = [];
  for (const row of rows) {
    const { parties, witnessSlots } = await partiesFor(s, me, row);
    const relevant = parties.filter((party) =>
      party === 'witness'
        ? true
        : defined.forms.some((form) => kit.hasPart(defined.kit, form, party)),
    );
    if (relevant.length === 0) continue;
    const loaded = await loadCaseKit(partyCase(s, row, me.userId), { kit: defined });
    if (!loaded) continue;
    for (const standing of loaded.standings) {
      for (const party of relevant) {
        if (!asks(loaded, standing, party, witnessSlots)) continue;
        out.push({
          caseId: row.id,
          joinerName: loaded.data.values['person.fullName'] ?? '',
          joiningDate: row.joiningDate,
          code: standing.form.code,
          title: standing.form.title,
          party,
          waiting: waitingFor(standing, party, witnessSlots),
        });
      }
    }
  }
  return out;
}

async function partyAccess(
  s: ScopedSession,
  caseId: string,
  code: string,
  party: Party,
  lock = false,
) {
  const me = await signer(s);
  const query = s.tx
    .select()
    .from(onboardingCases)
    .where(
      and(
        eq(onboardingCases.orgId, s.actor.orgId),
        eq(onboardingCases.id, caseId),
        ne(onboardingCases.status, 'cancelled'),
      ),
    );
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw new NotFoundError();
  const { parties, witnessSlots } = await partiesFor(s, me, row);
  if (!parties.includes(party)) throw new NotFoundError();
  const access = partyCase(s, row, me.userId);
  const loaded = await loadCaseKit(access);
  const standing = loaded?.standings.find((x) => x.form.code === code);
  if (!loaded || !standing || !asks(loaded, standing, party, witnessSlots))
    throw new NotFoundError();
  return { access, loaded, standing, witnessSlots };
}

export async function getMyKitPart(
  s: ScopedSession,
  caseId: string,
  code: string,
  party: Party,
): Promise<KitPartView> {
  const { access, loaded, standing, witnessSlots } = await partyAccess(s, caseId, code, party);
  const answers = (await readOwnAnswers(access, [party]))[party] ?? {};
  const mine = new Set(mySlots(standing, party, witnessSlots).map((x) => x.slot.id));
  const seen = partData(loaded.data, standing.form, party, loaded.kit.answers);
  // Once the person is leaving and the form has a return line for this signer, the screen shows it.
  const atExit = mySlots(standing, party, witnessSlots).some((x) => x.slot.atExit);
  const html = renderPartHtml(
    {
      kit: loaded.kit,
      branding: {
        entity: { legalName: loaded.data.values['job.entity'] ?? '', addressLines: [] },
      },
      fontCss: '',
    },
    {
      form: standing.form,
      party,
      data: loaded.data,
      marks: Object.fromEntries(standing.slots.map((x) => [x.slot.id, x.mark])),
      joinerReference:
        standing.slots.find((x) => x.slot.party === 'joiner' && x.mark)?.mark?.reference ?? null,
      stamp: shortFingerprint(
        fingerprintOf(printedOf(loaded, loaded.data, standing.form, party, atExit)),
      ),
      atExit,
    },
  );
  return {
    caseId,
    joinerName: loaded.data.values['person.fullName'] ?? '',
    code,
    title: standing.form.title,
    party,
    questions: kit.questionsFor(loaded.kit, seen, [standing.form], party, answers),
    slots: kit.slotView(standing, access.userId).filter((x) => mine.has(x.id)),
    html,
  };
}

export async function saveMyKitPart(
  s: ScopedSession,
  caseId: string,
  code: string,
  party: Party,
  values: Record<string, string | null>,
) {
  const { access, standing } = await partyAccess(s, caseId, code, party, true);
  return kit.saveAnswers(access, party, values, new Set(refsOf(standing.form)));
}

export async function prepareMyPartSignature(
  s: ScopedSession,
  caseId: string,
  code: string,
  party: Party,
  slot: string,
  deps: DocumentDeps = {},
) {
  const { access, standing, witnessSlots } = await partyAccess(s, caseId, code, party, true);
  if (!mySlots(standing, party, witnessSlots).some((x) => x.slot.id === slot))
    throw new NotFoundError();
  return kit.prepareSignature(access, code, slot, access.userId, deps);
}

/** Refuses unless the session's own user still holds the part the page waits for. */
async function assertHoldsPart(
  s: ScopedSession,
  row: CaseRow,
  page: { party: string | null; formCode: string | null; slot: string | null },
): Promise<void> {
  if (page.party === 'hr') {
    await hrWrite(s, row.id, p['onboarding.case.manage']);
    return;
  }
  const { parties, witnessSlots } = await partiesFor(s, await signer(s), row);
  const held =
    page.party === 'witness'
      ? witnessSlots.has(`${page.formCode}#${page.slot}`)
      : parties.includes(page.party as Party);
  if (!held) throw new NotFoundError();
}

/**
 * The platform's own signing screen, when the request is for a joining form: the same checks, and
 * the signature recorded on the page, so that there is one account of who signed. Null for any
 * other request.
 */
export async function signKitRequest(
  s: ScopedSession,
  requestId: string,
  input: SignFormInput,
  deps: DocumentDeps = {},
): Promise<{ versionId: string } | null> {
  const [page] = await s.tx
    .select({
      id: onboardingKitRenders.id,
      caseId: onboardingKitRenders.caseId,
      party: onboardingKitRenders.party,
    })
    .from(onboardingKitRenders)
    .where(
      and(
        eq(onboardingKitRenders.orgId, s.actor.orgId),
        eq(onboardingKitRenders.signingRequestId, requestId),
      ),
    );
  if (!page) return null;
  if (page.party !== 'joiner') return signCaseKit(s, page.caseId, page.id, input, deps);
  const access = await candidateAccess(s, page.caseId, { lock: true });
  return kit.signRender(access, page.id, input, deps);
}

/**
 * Takes back the pages waiting for an office signer or a witness who no longer holds the part, with
 * their signing requests. Nothing announces a changed role or seat, so the worker looks.
 */
export async function releaseLostParts(
  db: Database,
): Promise<{ released: number; failed: number }> {
  const waiting = await db
    .select({ page: onboardingKitRenders, row: onboardingCases })
    .from(onboardingKitRenders)
    .innerJoin(onboardingCases, eq(onboardingCases.id, onboardingKitRenders.caseId))
    .innerJoin(signingRequests, eq(signingRequests.id, onboardingKitRenders.signingRequestId))
    .where(
      and(
        eq(onboardingKitRenders.purpose, 'sign'),
        ne(onboardingKitRenders.party, 'joiner'),
        eq(onboardingKitRenders.signState, 'unsigned'),
        eq(onboardingKitRenders.superseded, false),
        eq(signingRequests.status, 'pending'),
      ),
    )
    .orderBy(asc(onboardingKitRenders.createdAt));
  const result = { released: 0, failed: 0 };
  for (const { page, row } of waiting) {
    // A row that cannot be dealt with is noted and left: the sweep that follows makes every
    // organisation's pages, and must be reached.
    try {
      if (await releaseIfLost(db, page, row)) result.released += 1;
    } catch (error) {
      result.failed += 1;
      console.warn(`[onboarding] kit page ${page.id} not released: ${(error as Error).name}`);
    }
  }
  return result;
}

async function releaseIfLost(
  db: Database,
  page: typeof onboardingKitRenders.$inferSelect,
  row: CaseRow,
): Promise<boolean> {
  const actor = await loadActor(db, { orgId: row.orgId, userId: page.signerUserId! });
  try {
    if (!actor.active) throw new NotFoundError();
    await withScope(db, actor, (s) => assertHoldsPart(s, row, page));
    return false;
  } catch (error) {
    if (!(error instanceof NotFoundError || error instanceof AccessDeniedError)) throw error;
  }
  await withScope(db, systemActor(row.orgId), async (s) => {
    await s.tx
      .update(onboardingKitRenders)
      .set({ superseded: true })
      .where(eq(onboardingKitRenders.id, page.id));
    await cancelSigningRequest(s, {
      requestId: page.signingRequestId!,
      reason: 'The signer no longer holds this part.',
    });
  });
  return true;
}

/** Signs a page waiting for the signed-in staff member (HR's box, or another signer's part). */
export async function signCaseKit(
  s: ScopedSession,
  caseId: string,
  renderId: string,
  input: SignFormInput,
  deps: DocumentDeps = {},
) {
  const userId = requireStaff(s);
  const [row] = await s.tx
    .select()
    .from(onboardingCases)
    .where(and(eq(onboardingCases.orgId, s.actor.orgId), eq(onboardingCases.id, caseId)))
    .for('update');
  if (!row || row.status === 'cancelled') throw new NotFoundError();
  const access = partyCase(s, row, userId);
  // Being asked once is not enough: the signer still holds this part on the day they sign it.
  const page = await kit.renderOfCase(access, renderId);
  if (page.signerUserId !== userId) throw new NotFoundError();
  await assertHoldsPart(s, row, page);
  // `signRender` refuses every page that is not waiting for this very person.
  return kit.signRender(access, renderId, input, deps);
}

/** The page waiting for this signer, to read before signing. */
export async function getMyPartFile(
  s: ScopedSession,
  caseId: string,
  renderId: string,
  deps: DocumentDeps = {},
) {
  const userId = requireStaff(s);
  const [row] = await s.tx
    .select()
    .from(onboardingCases)
    .where(and(eq(onboardingCases.orgId, s.actor.orgId), eq(onboardingCases.id, caseId)));
  if (!row) throw new NotFoundError();
  const access = partyCase(s, row, userId);
  const render = await kit.renderOfCase(access, renderId);
  if (render.signerUserId !== userId) throw new NotFoundError();
  return kit.renderFile(access, render, deps);
}
