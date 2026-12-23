import { createHash, randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, sql } from '@solarhr/db/orm';
import {
  caseAccessGrants,
  caseAttachments,
  caseConflicts,
  caseEntries,
  caseParties,
  caseState,
  confidentialCases,
  orgs,
  type CaseStateRow,
  type ConfidentialCaseRow,
  type Database,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  businessDate,
  hasPermission,
  notify,
  systemActor,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import { getObjectStore } from '@solarhr/core/storage';
import { now as clockNow } from './clock';
import {
  AUDIT,
  CONFIDENTIAL_PATH,
  EVENTS,
  MAX_ATTACHMENT_BYTES,
  ATTACHMENT_PREFIX,
  MAX_BODY_LENGTH,
  MIN_WORDS_LENGTH,
} from './constants';
import { committeeOf, currentMembers, type CommitteeKind } from './committee';
import {
  actingUser,
  activeStaff,
  managerUserOf,
  orgToday,
  randomReference,
  userNames,
} from './context';
import { helpdeskPermissions as p } from './permissions';
import { readStageLimits } from './policy';
import {
  FIRST_STAGE,
  appealOpen,
  filingWindow,
  nextStages,
  partitionReaders,
  stageClock,
  yearlySummary,
  type ExclusionReason,
  type MatterStage,
  type ReaderPreview,
  type RosterMember,
  type StageClock,
  type StageLimits,
  type YearlySummary,
} from './pure';

/*
 * Confidential matters: grievances and complaints of sexual harassment. Nothing in this file decides
 * who may read a row: the database does (migration 0043, `conf_*` functions and the restrictive
 * policies on every table here), keyed on the signed-in user. A service that forgets a check cannot
 * leak; a matter the caller may not read does not exist for them (NotFoundError, never "forbidden").
 * Everything written is appended; nothing is edited or deleted.
 */

export type Viewer = 'complainant' | 'member' | 'respondent';
/** Who an entry is for. One for a respondent names them: two respondents never read each other's. */
export type EntryAudience = 'committee' | 'complainant' | 'respondent';

export interface MatterSummary {
  id: string;
  reference: string;
  kind: CommitteeKind;
  viewer: Viewer;
  /** Hidden from the person complained about. */
  stage: string | null;
  stageStartedOn: string | null;
  raisedOn: string | null;
  /** What is due and whether it is late: the committee's view only. */
  clock: StageClock | null;
  presidingNamed: boolean;
  filedLate: boolean;
}

export interface EntryView {
  id: string;
  kind: string;
  audience: EntryAudience;
  /** Whom an entry for a respondent is addressed to (the committee's view). */
  recipientName: string | null;
  authorName: string;
  mine: boolean;
  body: string;
  data: Record<string, unknown> | null;
  createdAt: string;
}

export interface PartyView {
  userId: string;
  name: string;
  role: 'complainant' | 'respondent' | 'named';
  served: boolean;
}

export interface AttachmentView {
  id: string;
  fileName: string;
  mediaType: string;
  sizeBytes: number;
  audience: EntryAudience;
  authorName: string;
  createdAt: string;
}

export interface MatterDetail extends MatterSummary {
  entries: EntryView[];
  attachments: AttachmentView[];
  parties: PartyView[];
  /** Who can read this matter, by name: for the person who raised it and for the committee. */
  readers: RosterMember[] | null;
  excluded: ReaderPreview['excluded'] | null;
  actingPresiding: string | null;
  can: {
    write: boolean;
    reply: boolean;
    act: boolean;
    serve: PartyView[];
    advanceTo: MatterStage[];
    conciliation: boolean;
    appeal: boolean;
    withdraw: boolean;
    declareConflict: boolean;
    openToMember: boolean;
    /** The person complained about may appeal: a decision has been served on them and they have not yet. */
    respondentAppeal: boolean;
  };
}

const text = (value: string, code = 'errors.confidential.wordsNeeded'): string => {
  const trimmed = value.trim();
  if (trimmed.length < MIN_WORDS_LENGTH) throw new ValidationError(code);
  if (trimmed.length > MAX_BODY_LENGTH) throw new ValidationError('errors.confidential.tooLong');
  return trimmed;
};

/** A matter as the caller reads it: the header, and its state when they are allowed that (never the person complained about). */
interface Matter extends ConfidentialCaseRow {
  state: CaseStateRow | null;
}

/** Reads one matter the caller may read; a matter they may not read does not exist. */
async function loadMatter(s: ScopedSession, id: string): Promise<Matter> {
  const [row] = await s.tx
    .select({ c: confidentialCases, st: caseState })
    .from(confidentialCases)
    .leftJoin(caseState, eq(caseState.caseId, confidentialCases.id))
    .where(and(eq(confidentialCases.orgId, s.actor.orgId), eq(confidentialCases.id, id)));
  if (!row) throw new NotFoundError('errors.confidential.notFound');
  return { ...row.c, state: row.st };
}

/** The state of a matter, for those who read it; anyone else has none, and the matter is not theirs to move. */
function stateOf(row: Matter): CaseStateRow {
  if (!row.state) throw new NotFoundError('errors.confidential.notFound');
  return row.state;
}

interface Relation {
  complainant: boolean;
  reader: boolean;
  served: boolean;
}

async function relationTo(s: ScopedSession, row: { id: string }): Promise<Relation> {
  const result = await s.tx.execute<{ complainant: boolean; reader: boolean; served: boolean }>(
    sql`select conf_is_complainant(${row.id}::uuid) as complainant, conf_is_reader(${row.id}::uuid) as reader, conf_is_served(${row.id}::uuid) as served`,
  );
  const r = result.rows[0];
  return {
    complainant: r?.complainant === true,
    reader: r?.reader === true,
    served: r?.served === true,
  };
}

const viewerOf = (r: Relation): Viewer =>
  r.complainant ? 'complainant' : r.reader ? 'member' : 'respondent';

async function readerIds(s: ScopedSession, caseId: string): Promise<string[]> {
  const result = await s.tx.execute<{ user_id: string }>(
    sql`select user_id from conf_reader_ids(${caseId}::uuid)`,
  );
  return result.rows.map((r) => r.user_id);
}

/**
 * Tells the readers that a party wrote, without showing the caller who the readers are: the database
 * function writes the one fixed notification itself (a respondent may not read the roster).
 */
async function pingReaders(s: ScopedSession, caseId: string): Promise<void> {
  await s.tx.execute(sql`select conf_ping_readers(${caseId}::uuid)`);
}

/** Every notification about a matter says the same fixed thing and points at the same place. */
async function ping(s: ScopedSession, recipients: readonly string[]): Promise<void> {
  const to = [...new Set(recipients)].filter((id) => id !== s.actor.userId);
  if (to.length === 0) return;
  await notify(s, {
    event: EVENTS.confidential,
    recipients: to,
    vars: {},
    link: { path: CONFIDENTIAL_PATH },
  });
}

async function writeEntry(
  s: ScopedSession,
  row: {
    caseId: string;
    kind: string;
    audience: EntryAudience;
    body: string;
    data?: Record<string, unknown>;
    /** The person complained about an entry for a respondent is addressed to. */
    recipientUserId?: string | null;
  },
): Promise<string> {
  const [entry] = await s.tx
    .insert(caseEntries)
    .values({
      orgId: s.actor.orgId,
      caseId: row.caseId,
      kind: row.kind,
      audience: row.audience,
      recipientUserId: row.recipientUserId ?? null,
      authorUserId: actingUser(s),
      body: row.body,
      data: row.data ?? null,
      createdAt: clockNow(),
    })
    .returning({ id: caseEntries.id });
  return entry!.id;
}

/** The audit entry of a matter: what happened, never the words (those are only in the matter). */
async function audit(
  s: ScopedSession,
  caseId: string,
  action: string,
  after?: Record<string, unknown>,
): Promise<void> {
  await s.audit({
    action,
    entityType: AUDIT.matter,
    entityId: caseId,
    ...(after ? { after } : {}),
  });
}

async function limitsOrNull(s: ScopedSession, today: string): Promise<StageLimits | null> {
  try {
    return await readStageLimits(s, today);
  } catch {
    return null;
  }
}

function summarise(
  row: Matter,
  relation: Relation,
  limits: StageLimits | null,
  today: string,
): MatterSummary {
  const viewer = viewerOf(relation);
  const committee = viewer === 'member';
  const st = viewer === 'respondent' ? null : row.state;
  return {
    id: row.id,
    reference: row.reference,
    kind: row.kind as CommitteeKind,
    viewer,
    stage: st?.stage ?? null,
    stageStartedOn: st?.stageStartedOn ?? null,
    raisedOn: st?.raisedOn ?? null,
    clock:
      committee && limits && st
        ? stageClock(row.kind as CommitteeKind, st.stage, st.stageStartedOn, today, limits)
        : null,
    presidingNamed: committee && (st?.presidingNamed ?? false),
    filedLate: committee && (st?.filedLate ?? false),
  };
}

/* ── Raising ───────────────────────────────────────────────────────────────────────────────────── */

export interface RaiseInput {
  kind: CommitteeKind;
  words: string;
  /** Complaints of harassment: when it happened. */
  incidentOn?: string | null | undefined;
  /** Asked for, never required to file: why a complaint is made after the usual period. */
  lateReason?: string | null | undefined;
  respondents: readonly string[];
  named: readonly string[];
  /** The matter is about the person's own reporting manager. */
  aboutManager: boolean;
}

/** Who will be able to read a matter if it is raised now (what the person sees before submitting). */
export async function readersFor(
  s: ScopedSession,
  input: Pick<RaiseInput, 'kind' | 'respondents' | 'named' | 'aboutManager'>,
): Promise<ReaderPreview & { committee: { id: string; name: string; kind: CommitteeKind } }> {
  const me = actingUser(s);
  const committee = await committeeOf(s, input.kind);
  const members = await currentMembers(s, committee.id);
  const exclusions = new Map<string, ExclusionReason>();
  for (const id of [...input.respondents, ...input.named]) exclusions.set(id, 'named');
  if (input.aboutManager) {
    const manager = await managerUserOf(s, me);
    if (manager && !exclusions.has(manager)) exclusions.set(manager, 'manager');
  }
  exclusions.set(me, 'self');
  return { ...partitionReaders(members, exclusions), committee };
}

export async function raiseMatter(
  s: ScopedSession,
  input: RaiseInput,
): Promise<{ id: string; reference: string; readers: RosterMember[] }> {
  const me = actingUser(s);
  if (!hasPermission(s.actor, p['confidential.case.raise'])) throw new AccessDeniedError();
  const words = text(input.words);
  const today = await orgToday(s);
  const respondents = [...new Set(input.respondents)].filter((id) => id !== me);
  const named = [...new Set(input.named)].filter((id) => id !== me && !respondents.includes(id));
  const known = await activeStaff(s, [...respondents, ...named]);
  if ([...respondents, ...named].some((id) => !known.has(id))) {
    throw new NotFoundError('errors.confidential.noSuchPerson');
  }
  const preview = await readersFor(s, {
    kind: input.kind,
    respondents,
    named,
    aboutManager: input.aboutManager,
  });
  if (preview.readers.length === 0) throw new ConflictError('errors.confidential.noReaders');
  const limits = await readStageLimits(s, today);

  let filedLate = false;
  let lateReason: string | null = null;
  if (input.kind === 'posh') {
    if (!input.incidentOn) throw new ValidationError('errors.confidential.incidentDateNeeded');
    if (input.incidentOn > today) throw new ValidationError('errors.confidential.incidentInFuture');
    const window = filingWindow(input.incidentOn, today, limits.posh);
    if (window !== 'within') {
      filedLate = true;
      // The committee is told and asks for the reason; the complaint is never refused for being late.
      lateReason = text(input.lateReason ?? '', 'errors.confidential.lateReasonNeeded');
    }
  }

  const manager = input.aboutManager ? await managerUserOf(s, me) : null;
  const parties = new Map<string, 'respondent' | 'named'>();
  for (const id of respondents) parties.set(id, 'respondent');
  for (const id of named) parties.set(id, 'named');
  if (manager && manager !== me && !parties.has(manager)) parties.set(manager, 'named');

  const committee = preview.committee;
  // The header carries no identity: the person who raised it is a party, added at once to the empty header.
  const caseId = randomUUID();
  const reference = randomReference(input.kind === 'posh' ? 'IC' : 'GR');
  await s.tx.insert(confidentialCases).values({
    id: caseId,
    orgId: s.actor.orgId,
    committeeId: committee.id,
    kind: input.kind,
    reference,
  });
  await s.tx
    .insert(caseParties)
    .values({ orgId: s.actor.orgId, caseId, userId: me, role: 'complainant' });
  await s.tx.insert(caseState).values({
    caseId,
    orgId: s.actor.orgId,
    stage: FIRST_STAGE[input.kind],
    stageStartedOn: today,
    raisedOn: today,
    incidentOn: input.incidentOn ?? null,
    filedLate,
    aboutManager: input.aboutManager,
    presidingNamed: preview.presidingNamed,
  });
  for (const [userId, role] of parties) {
    await s.tx
      .insert(caseParties)
      .values({ orgId: s.actor.orgId, caseId, userId, role })
      .onConflictDoNothing();
  }
  await writeEntry(s, { caseId, kind: 'statement', audience: 'complainant', body: words });
  if (lateReason) {
    await writeEntry(s, {
      caseId,
      kind: 'note',
      audience: 'complainant',
      body: lateReason,
      data: { lateReason: true },
    });
  }
  await writeEntry(s, {
    caseId,
    kind: 'stage',
    audience: 'complainant',
    body: FIRST_STAGE[input.kind],
    data: { to: FIRST_STAGE[input.kind] },
  });
  await audit(s, caseId, 'confidential.raise', { stage: FIRST_STAGE[input.kind] });
  await ping(
    s,
    preview.readers.map((r) => r.userId),
  );
  return { id: caseId, reference, readers: preview.readers };
}

/* ── Reading ───────────────────────────────────────────────────────────────────────────────────── */

/** The matters the caller may read, newest first. Nobody else's: the database returns only theirs. */
export async function listMatters(s: ScopedSession): Promise<MatterSummary[]> {
  actingUser(s);
  const rows = await s.tx
    .select({ c: confidentialCases, st: caseState })
    .from(confidentialCases)
    .leftJoin(caseState, eq(caseState.caseId, confidentialCases.id))
    .where(eq(confidentialCases.orgId, s.actor.orgId))
    .orderBy(desc(confidentialCases.createdAt))
    .limit(200);
  if (rows.length === 0) return [];
  const today = await orgToday(s);
  const limits = await limitsOrNull(s, today);
  const out: MatterSummary[] = [];
  for (const r of rows) {
    const row: Matter = { ...r.c, state: r.st };
    out.push(summarise(row, await relationTo(s, row), limits, today));
  }
  return out;
}

export async function getMatter(s: ScopedSession, id: string): Promise<MatterDetail> {
  const me = actingUser(s);
  const row = await loadMatter(s, id);
  const relation = await relationTo(s, row);
  const today = await orgToday(s);
  const limits = await limitsOrNull(s, today);
  const summary = summarise(row, relation, limits, today);

  const entryRows = await s.tx
    .select()
    .from(caseEntries)
    .where(and(eq(caseEntries.orgId, s.actor.orgId), eq(caseEntries.caseId, id)))
    .orderBy(asc(caseEntries.createdAt), asc(caseEntries.id));
  const attachmentRows = await s.tx
    .select()
    .from(caseAttachments)
    .where(and(eq(caseAttachments.orgId, s.actor.orgId), eq(caseAttachments.caseId, id)))
    .orderBy(asc(caseAttachments.createdAt));
  const partyRows = await s.tx
    .select()
    .from(caseParties)
    .where(and(eq(caseParties.orgId, s.actor.orgId), eq(caseParties.caseId, id)));

  const readerList = relation.complainant || relation.reader ? await readerIds(s, id) : [];
  const members =
    relation.complainant || relation.reader ? await currentMembers(s, row.committeeId) : [];
  const names = await userNames(s, [
    ...entryRows.map((e) => e.authorUserId),
    ...attachmentRows.map((a) => a.authorUserId),
    ...partyRows.map((q) => q.userId),
    ...entryRows.map((e) => e.recipientUserId),
  ]);

  // The people named are the committee's to see: a party reads only their own row, and is not shown it.
  const parties: PartyView[] = relation.reader
    ? partyRows.map((q) => ({
        userId: q.userId,
        name: names.get(q.userId) ?? '',
        role: q.role as PartyView['role'],
        served: q.servedAt !== null,
      }))
    : [];
  const readerSet = new Set(readerList);
  const readers = members.filter((m) => readerSet.has(m.userId));
  const excluded = members
    .filter((m) => !readerSet.has(m.userId))
    .map((m) => ({
      ...m,
      reason: (parties.some((q) => q.userId === m.userId) ? 'named' : 'other') as ExclusionReason,
    }));
  const preview = partitionReaders(
    members,
    new Map(excluded.map((m) => [m.userId, m.reason] as const)),
  );
  const st = row.state;
  const closed = st ? st.stage === 'closed' || st.stage === 'withdrawn' : false;
  const canAppealNow =
    relation.complainant &&
    st !== null &&
    st.stage === 'closed' &&
    limits !== null &&
    appealOpen({
      closedOn: st.closedOn,
      today,
      appealDays: row.kind === 'posh' ? limits.posh.appealDays : limits.grievance.appealDays,
      appealUsed: st.appealUsed,
    });

  return {
    ...summary,
    entries: entryRows.map((e) => ({
      id: e.id,
      kind: e.kind,
      audience: e.audience as EntryAudience,
      recipientName:
        relation.reader && e.recipientUserId ? (names.get(e.recipientUserId) ?? '') : null,
      authorName: names.get(e.authorUserId) ?? '',
      mine: e.authorUserId === me,
      body: e.body,
      data: e.data,
      createdAt: e.createdAt.toISOString(),
    })),
    attachments: attachmentRows.map((a) => ({
      id: a.id,
      fileName: a.fileName,
      mediaType: a.mediaType,
      sizeBytes: a.sizeBytes,
      audience: a.audience as EntryAudience,
      authorName: names.get(a.authorUserId) ?? '',
      createdAt: a.createdAt.toISOString(),
    })),
    parties,
    readers: relation.complainant || relation.reader ? readers : null,
    excluded: relation.complainant || relation.reader ? excluded : null,
    actingPresiding:
      relation.complainant || relation.reader ? (preview.actingPresiding?.name ?? null) : null,
    can: {
      write: relation.complainant && !closed,
      reply: relation.served && !closed,
      act: relation.reader,
      serve: relation.reader ? parties.filter((q) => q.role === 'respondent' && !q.served) : [],
      advanceTo: relation.reader && st ? [...nextStages(row.kind as CommitteeKind, st.stage)] : [],
      conciliation: relation.complainant && row.kind === 'posh' && st?.stage === 'acknowledged',
      appeal: canAppealNow,
      withdraw: relation.complainant && row.kind === 'grievance' && !closed,
      declareConflict: relation.reader,
      openToMember:
        relation.reader &&
        preview.actingPresiding?.userId === me &&
        members.length > readers.length,
      respondentAppeal:
        relation.served &&
        entryRows.some((e) => e.kind === 'decision') &&
        !entryRows.some((e) => e.kind === 'appeal' && e.authorUserId === me),
    },
  };
}

/* ── Writing ───────────────────────────────────────────────────────────────────────────────────── */

export interface EntryInput {
  matterId: string;
  kind: 'statement' | 'reply' | 'note' | 'notice' | 'decision' | 'appeal';
  body: string;
  /**
   * The committee chooses who reads what it writes; everyone else writes to the committee. `both` is
   * the person who raised it and one respondent: two entries, written together.
   */
  audience?: EntryAudience | 'both' | undefined;
  /** The respondent an entry for a respondent is addressed to (the only served one when left out). */
  recipientUserId?: string | null | undefined;
}

interface Target {
  audience: EntryAudience;
  recipient: string | null;
}

/** The respondents the matter has been served on (what the committee may address). */
async function servedRespondents(s: ScopedSession, caseId: string): Promise<string[]> {
  const rows = await s.tx
    .select({ userId: caseParties.userId, servedAt: caseParties.servedAt })
    .from(caseParties)
    .where(and(eq(caseParties.caseId, caseId), eq(caseParties.role, 'respondent')));
  return rows.filter((r) => r.servedAt !== null).map((r) => r.userId);
}

/**
 * What an entry is addressed to. Never to a person it has not been served on, and an entry for a
 * respondent names that one respondent.
 */
async function targetsFor(
  s: ScopedSession,
  relation: Relation,
  caseId: string,
  input: Pick<EntryInput, 'kind' | 'audience' | 'recipientUserId'>,
): Promise<Target[]> {
  if (relation.reader) {
    if (input.kind === 'statement' || input.kind === 'reply') {
      throw new ValidationError('errors.confidential.committeeWrites');
    }
    const audience = input.audience ?? (input.kind === 'note' ? 'committee' : 'complainant');
    if (audience === 'committee' || audience === 'complainant') {
      if (audience === 'committee' && input.kind !== 'note' && input.kind !== 'stage') {
        throw new ValidationError('errors.confidential.audienceNeeded');
      }
      return [{ audience, recipient: null }];
    }
    const served = await servedRespondents(s, caseId);
    const who = input.recipientUserId ?? (served.length === 1 ? (served[0] ?? null) : null);
    if (!who) throw new ValidationError('errors.confidential.recipientNeeded');
    if (!served.includes(who)) throw new ValidationError('errors.confidential.notServed');
    return audience === 'both'
      ? [
          { audience: 'complainant', recipient: null },
          { audience: 'respondent', recipient: who },
        ]
      : [{ audience: 'respondent', recipient: who }];
  }
  if (relation.complainant) {
    if (input.kind !== 'statement') throw new AccessDeniedError('errors.confidential.notFound');
    return [{ audience: 'complainant', recipient: null }];
  }
  if (relation.served) {
    if (input.kind !== 'reply') throw new AccessDeniedError('errors.confidential.notFound');
    return [{ audience: 'respondent', recipient: actingUser(s) }];
  }
  throw new NotFoundError('errors.confidential.notFound');
}

/** Adds words to a matter. Never edits what is there. */
export async function addEntry(s: ScopedSession, input: EntryInput): Promise<string> {
  actingUser(s);
  const row = await loadMatter(s, input.matterId);
  const relation = await relationTo(s, row);
  const targets = await targetsFor(s, relation, row.id, input);
  if (row.state?.stage === 'withdrawn') throw new ConflictError('errors.confidential.closed');
  const body = text(input.body);
  let first = '';
  for (const target of targets) {
    const id = await writeEntry(s, {
      caseId: row.id,
      kind: input.kind,
      audience: target.audience,
      recipientUserId: target.recipient,
      body,
    });
    first ||= id;
  }
  await audit(s, row.id, `confidential.${input.kind}`);
  await notifyAfterWrite(s, row.id, relation, targets);
  return first;
}

/** Who hears of a new entry: the committee hears of the parties' words; a party hears of what is addressed to them. */
async function notifyAfterWrite(
  s: ScopedSession,
  caseId: string,
  relation: Relation,
  targets: readonly Target[],
): Promise<void> {
  if (!relation.reader) {
    await pingReaders(s, caseId);
    return;
  }
  const recipients: string[] = [];
  for (const target of targets) {
    if (target.audience === 'complainant') recipients.push(await complainantOf(s, caseId));
    if (target.audience === 'respondent' && target.recipient) recipients.push(target.recipient);
  }
  await ping(s, recipients);
}

export interface ServeInput {
  matterId: string;
  respondentUserId: string;
  /** What the committee serves on the person: only this, and only now. */
  notice: string;
}

/** Serves the matter on the person complained about. Until then they cannot know it exists. */
export async function serveMatter(s: ScopedSession, input: ServeInput): Promise<void> {
  const me = actingUser(s);
  const row = await loadMatter(s, input.matterId);
  const relation = await relationTo(s, row);
  if (!relation.reader) throw new NotFoundError('errors.confidential.notFound');
  const notice = text(input.notice);
  const [party] = await s.tx
    .select()
    .from(caseParties)
    .where(
      and(
        eq(caseParties.caseId, row.id),
        eq(caseParties.userId, input.respondentUserId),
        eq(caseParties.role, 'respondent'),
      ),
    );
  if (!party) throw new NotFoundError('errors.confidential.noSuchParty');
  if (party.servedAt) throw new ConflictError('errors.confidential.alreadyServed');
  await s.tx
    .update(caseParties)
    .set({ servedAt: clockNow(), servedBy: me })
    .where(eq(caseParties.id, party.id));
  // The notice is written after the person can read: the entry addressed to them is their copy.
  await writeEntry(s, {
    caseId: row.id,
    kind: 'notice',
    audience: 'respondent',
    recipientUserId: input.respondentUserId,
    body: notice,
  });
  await audit(s, row.id, 'confidential.serve');
  await ping(s, [input.respondentUserId]);
}

export interface AdvanceInput {
  matterId: string;
  to: MatterStage;
  note?: string | undefined;
}

/** Moves a matter to its next stage. A late stage still moves: lateness is shown, never a block. */
export async function advanceStage(s: ScopedSession, input: AdvanceInput): Promise<void> {
  actingUser(s);
  const row = await loadMatter(s, input.matterId);
  const relation = await relationTo(s, row);
  if (!relation.reader) throw new NotFoundError('errors.confidential.notFound');
  const kind = row.kind as CommitteeKind;
  const st = stateOf(row);
  if (!nextStages(kind, st.stage).includes(input.to)) {
    throw new ConflictError('errors.confidential.stageNotAllowed');
  }
  if (input.to === 'conciliation') {
    const [asked] = await s.tx
      .select({ id: caseEntries.id })
      .from(caseEntries)
      .where(
        and(
          eq(caseEntries.caseId, row.id),
          eq(caseEntries.kind, 'statement'),
          sql`${caseEntries.data}->>'conciliation' = 'true'`,
        ),
      );
    // Conciliation happens only because the person who complained asked for it.
    if (!asked) throw new ConflictError('errors.confidential.conciliationNotRequested');
  }
  if (input.to === 'appeal') {
    // The committee moves a matter to appeal once an appeal has been recorded, and only once.
    if (st.appealUsed) throw new ConflictError('errors.confidential.alreadyAppealed');
    const [filed] = await s.tx
      .select({ id: caseEntries.id })
      .from(caseEntries)
      .where(and(eq(caseEntries.caseId, row.id), eq(caseEntries.kind, 'appeal')));
    if (!filed) throw new ConflictError('errors.confidential.appealNotFiled');
  }
  await moveTo(s, row.id, st, input.to, input.note);
  await audit(s, row.id, 'confidential.stage', { from: st.stage, to: input.to });
  await ping(s, [await complainantOf(s, row.id)]);
}

/** The login that raised a matter: asked only by those who may read the party rows. */
async function complainantOf(s: ScopedSession, caseId: string): Promise<string> {
  const [who] = await s.tx
    .select({ userId: caseParties.userId })
    .from(caseParties)
    .where(and(eq(caseParties.caseId, caseId), eq(caseParties.role, 'complainant')));
  if (!who) throw new NotFoundError('errors.confidential.notFound');
  return who.userId;
}

async function moveTo(
  s: ScopedSession,
  caseId: string,
  from: CaseStateRow,
  to: MatterStage,
  note?: string,
): Promise<void> {
  const today = await orgToday(s);
  await s.tx
    .update(caseState)
    .set({
      stage: to,
      stageStartedOn: today,
      updatedAt: clockNow(),
      ...(to === 'closed' || to === 'withdrawn' ? { closedOn: today } : {}),
      ...(to === 'appeal' ? { appealUsed: true } : {}),
    })
    .where(eq(caseState.caseId, caseId));
  await writeEntry(s, {
    caseId,
    kind: 'stage',
    audience: 'complainant',
    body: note?.trim() ? note.trim() : to,
    data: { from: from.stage, to },
  });
}

/** POSH: the person who complained asks for conciliation (never a payment). */
export async function requestConciliation(s: ScopedSession, matterId: string): Promise<void> {
  actingUser(s);
  const row = await loadMatter(s, matterId);
  const relation = await relationTo(s, row);
  if (!relation.complainant) throw new NotFoundError('errors.confidential.notFound');
  if (row.kind !== 'posh' || stateOf(row).stage !== 'acknowledged') {
    throw new ConflictError('errors.confidential.stageNotAllowed');
  }
  await writeEntry(s, {
    caseId: row.id,
    kind: 'statement',
    audience: 'complainant',
    body: 'conciliation.requested',
    data: { conciliation: true },
  });
  await audit(s, row.id, 'confidential.conciliation_request');
  await pingReaders(s, row.id);
}

/** A grievance may be withdrawn by the person who raised it, until it is closed. */
export async function withdrawMatter(s: ScopedSession, matterId: string): Promise<void> {
  actingUser(s);
  const row = await loadMatter(s, matterId);
  const relation = await relationTo(s, row);
  if (!relation.complainant) throw new NotFoundError('errors.confidential.notFound');
  const st = stateOf(row);
  if (row.kind !== 'grievance' || st.stage === 'closed' || st.stage === 'withdrawn') {
    throw new ConflictError('errors.confidential.stageNotAllowed');
  }
  await moveTo(s, row.id, st, 'withdrawn');
  await audit(s, row.id, 'confidential.withdraw');
  await pingReaders(s, row.id);
}

/** One appeal, by the person who raised the matter, within the time the pack gives. */
export async function fileAppeal(
  s: ScopedSession,
  input: { matterId: string; words: string; lateReason?: string | null | undefined },
): Promise<void> {
  actingUser(s);
  const row = await loadMatter(s, input.matterId);
  const relation = await relationTo(s, row);
  if (!relation.complainant) throw new NotFoundError('errors.confidential.notFound');
  const st = stateOf(row);
  if (st.stage !== 'closed' || st.appealUsed) {
    throw new ConflictError('errors.confidential.stageNotAllowed');
  }
  const today = await orgToday(s);
  const limits = await readStageLimits(s, today);
  const days = row.kind === 'posh' ? limits.posh.appealDays : limits.grievance.appealDays;
  const inTime = appealOpen({ closedOn: st.closedOn, today, appealDays: days, appealUsed: false });
  const late = inTime ? null : text(input.lateReason ?? '', 'errors.confidential.lateReasonNeeded');
  await writeEntry(s, {
    caseId: row.id,
    kind: 'statement',
    audience: 'complainant',
    body: text(input.words),
    data: { appeal: true },
  });
  if (late) {
    await writeEntry(s, {
      caseId: row.id,
      kind: 'note',
      audience: 'complainant',
      body: late,
      data: { lateReason: true },
    });
  }
  await moveTo(s, row.id, st, 'appeal');
  await audit(s, row.id, 'confidential.appeal');
  await pingReaders(s, row.id);
}

/**
 * The person complained about appeals once a decision has been served on them: one entry of kind
 * appeal (the database allows it only after a served decision and only once). The days run from the
 * day the decision was served; a late one is accepted with a reason. The committee moves the stage.
 */
export async function fileRespondentAppeal(
  s: ScopedSession,
  input: { matterId: string; words: string; lateReason?: string | null | undefined },
): Promise<void> {
  const me = actingUser(s);
  const row = await loadMatter(s, input.matterId);
  const relation = await relationTo(s, row);
  if (!relation.served) throw new NotFoundError('errors.confidential.notFound');
  const entries = await s.tx
    .select({
      kind: caseEntries.kind,
      authorUserId: caseEntries.authorUserId,
      createdAt: caseEntries.createdAt,
    })
    .from(caseEntries)
    .where(and(eq(caseEntries.orgId, s.actor.orgId), eq(caseEntries.caseId, row.id)));
  const decisions = entries.filter((e) => e.kind === 'decision');
  if (decisions.length === 0) throw new ConflictError('errors.confidential.noDecisionServed');
  if (entries.some((e) => e.kind === 'appeal' && e.authorUserId === me)) {
    throw new ConflictError('errors.confidential.alreadyAppealed');
  }
  const today = await orgToday(s);
  const limits = await readStageLimits(s, today);
  const days = row.kind === 'posh' ? limits.posh.appealDays : limits.grievance.appealDays;
  const servedOn = await orgToday(
    s,
    new Date(Math.max(...decisions.map((d) => d.createdAt.getTime()))),
  );
  const late = appealOpen({ closedOn: servedOn, today, appealDays: days, appealUsed: false })
    ? null
    : text(input.lateReason ?? '', 'errors.confidential.lateReasonNeeded');
  await writeEntry(s, {
    caseId: row.id,
    kind: 'appeal',
    audience: 'respondent',
    recipientUserId: me,
    body: text(input.words),
    data: late ? { lateReason: late } : {},
  });
  await audit(s, row.id, 'confidential.appeal_respondent');
  await pingReaders(s, row.id);
}

/** A member declares a conflict and is out of this matter from then on. */
export async function declareConflict(
  s: ScopedSession,
  input: { matterId: string; reason: string },
): Promise<void> {
  const me = actingUser(s);
  const row = await loadMatter(s, input.matterId);
  const relation = await relationTo(s, row);
  if (!relation.reader) throw new NotFoundError('errors.confidential.notFound');
  const reason = text(input.reason, 'errors.confidential.reasonNeeded');
  // An open matter is never left with nobody who can read it.
  const others = (await readerIds(s, row.id)).filter((id) => id !== me);
  const open = row.state ? row.state.stage !== 'closed' && row.state.stage !== 'withdrawn' : false;
  if (open && others.length === 0) throw new ConflictError('errors.confidential.lastReader');
  // Written first: once the conflict is recorded the member can no longer write in the matter.
  await writeEntry(s, { caseId: row.id, kind: 'conflict', audience: 'committee', body: reason });
  await audit(s, row.id, 'confidential.conflict');
  await s.tx.insert(caseConflicts).values({
    orgId: s.actor.orgId,
    caseId: row.id,
    userId: me,
    reason,
  });
}

/** The presiding member opens an older matter to a member who joined after it began, with a reason. */
export async function openToMember(
  s: ScopedSession,
  input: { matterId: string; userId: string; reason: string },
): Promise<void> {
  const me = actingUser(s);
  const row = await loadMatter(s, input.matterId);
  const relation = await relationTo(s, row);
  if (!relation.reader) throw new NotFoundError('errors.confidential.notFound');
  const members = await currentMembers(s, row.committeeId);
  const readers = new Set(await readerIds(s, row.id));
  const presiding = members.find((m) => m.role === 'presiding');
  const acting =
    presiding && readers.has(presiding.userId)
      ? presiding.userId
      : [...members]
          .filter((m) => readers.has(m.userId))
          .sort(
            (a, b) => a.joinedAt.localeCompare(b.joinedAt) || a.userId.localeCompare(b.userId),
          )[0]?.userId;
  if (acting !== me) throw new AccessDeniedError('errors.confidential.presidingOnly');
  const target = members.find((m) => m.userId === input.userId);
  if (!target) throw new NotFoundError('errors.confidential.noSuchPerson');
  const [named] = await s.tx
    .select({ id: caseParties.id })
    .from(caseParties)
    .where(and(eq(caseParties.caseId, row.id), eq(caseParties.userId, input.userId)));
  // Everyone in the matter, the person who raised it included, is a party and cannot be let in as a reader.
  if (named) throw new ConflictError('errors.confidential.excluded');
  const reason = text(input.reason, 'errors.confidential.reasonNeeded');
  await s.tx.insert(caseAccessGrants).values({
    orgId: s.actor.orgId,
    caseId: row.id,
    userId: input.userId,
    reason,
    grantedBy: me,
  });
  await writeEntry(s, { caseId: row.id, kind: 'access', audience: 'committee', body: reason });
  await audit(s, row.id, 'confidential.open_to_member');
  await ping(s, [input.userId]);
}

/* ── Attachments: readable only through the matter ─────────────────────────────────────────────── */

const ALLOWED_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  txt: 'text/plain',
};

export async function addAttachment(
  s: ScopedSession,
  input: {
    matterId: string;
    fileName: string;
    bytes: Uint8Array;
    audience?: EntryAudience | undefined;
    recipientUserId?: string | null | undefined;
  },
): Promise<string> {
  const me = actingUser(s);
  const row = await loadMatter(s, input.matterId);
  const relation = await relationTo(s, row);
  const [target] = await targetsFor(s, relation, row.id, {
    kind: relation.reader ? 'note' : relation.complainant ? 'statement' : 'reply',
    audience: input.audience,
    recipientUserId: input.recipientUserId,
  });
  if (!target) throw new NotFoundError('errors.confidential.notFound');
  if (row.state?.stage === 'withdrawn') throw new ConflictError('errors.confidential.closed');
  if (input.bytes.byteLength === 0 || input.bytes.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new ValidationError('errors.confidential.fileSize');
  }
  const fileName = input.fileName.replace(/[^\w.\- ]+/g, '_').slice(0, 120);
  const extension = fileName.split('.').pop()?.toLowerCase() ?? '';
  const mediaType = ALLOWED_TYPES[extension];
  if (!mediaType) throw new ValidationError('errors.confidential.fileType');
  // The key is random: it carries no matter, name or file name (those are in the restricted table).
  const key = `${ATTACHMENT_PREFIX}${randomUUID()}`;
  await getObjectStore().put(key, input.bytes, { contentType: mediaType });
  const [saved] = await s.tx
    .insert(caseAttachments)
    .values({
      orgId: s.actor.orgId,
      caseId: row.id,
      audience: target.audience,
      recipientUserId: target.recipient,
      authorUserId: me,
      fileName,
      mediaType,
      sizeBytes: input.bytes.byteLength,
      sha256: createHash('sha256').update(input.bytes).digest('hex'),
      storageKey: key,
      createdAt: clockNow(),
    })
    .returning({ id: caseAttachments.id });
  await audit(s, row.id, 'confidential.attach');
  await notifyAfterWrite(s, row.id, relation, [target]);
  return saved!.id;
}

/**
 * A short-lived signed link to an attachment, issued only after its row has been read under row-level
 * security (a row the caller may not read does not exist). The link names the random key and nothing else.
 */
export async function attachmentLink(
  s: ScopedSession,
  attachmentId: string,
): Promise<{ fileName: string; mediaType: string; url: string; expiresInSeconds: number }> {
  actingUser(s);
  const [row] = await s.tx
    .select()
    .from(caseAttachments)
    .where(and(eq(caseAttachments.orgId, s.actor.orgId), eq(caseAttachments.id, attachmentId)));
  if (!row) throw new NotFoundError('errors.confidential.notFound');
  const expiresInSeconds = 60;
  const url = await getObjectStore().presignGet(row.storageKey, {
    expiresInSeconds,
    fileName: row.fileName,
    contentType: row.mediaType,
  });
  await audit(s, row.caseId, 'confidential.attachment_read');
  return { fileName: row.fileName, mediaType: row.mediaType, url, expiresInSeconds };
}

/* ── For the committee: the year in counts, and what needs doing ────────────────────────────────── */

export interface CommitteeYear extends YearlySummary {
  year: number;
  kind: CommitteeKind;
}

/** Counts only (received, closed, open beyond the inquiry limit), over the matters the caller may read. */
export async function committeeYear(
  s: ScopedSession,
  input: { kind: CommitteeKind; year: number },
): Promise<CommitteeYear> {
  actingUser(s);
  const today = await orgToday(s);
  const limits = await readStageLimits(s, today);
  const rows = await s.tx
    .select({
      raisedOn: caseState.raisedOn,
      stage: caseState.stage,
      kind: confidentialCases.kind,
      id: confidentialCases.id,
    })
    .from(confidentialCases)
    .innerJoin(caseState, eq(caseState.caseId, confidentialCases.id))
    .where(and(eq(confidentialCases.orgId, s.actor.orgId), eq(confidentialCases.kind, input.kind)));
  const mine: typeof rows = [];
  for (const r of rows) {
    const result = await s.tx.execute<{ ok: boolean }>(
      sql`select conf_is_reader(${r.id}::uuid) as ok`,
    );
    if (result.rows[0]?.ok) mine.push(r);
  }
  const summary = yearlySummary(
    mine.map((r) => ({ raisedOn: r.raisedOn, stage: r.stage, kind: r.kind as CommitteeKind })),
    {
      from: `${input.year}-01-01`,
      to: `${input.year}-12-31`,
      today,
      inquiryDays: limits.posh.inquiryDays,
    },
  );
  return { ...summary, year: input.year, kind: input.kind };
}

/**
 * What the committee has waiting, for the home: the number of matters whose current stage is late.
 * Only matters the caller may read are counted (the database answers), so nobody else gets a row.
 */
export async function confidentialWork(
  s: ScopedSession,
): Promise<{ matters: number; late: number } | null> {
  if (!s.actor.userId || !hasPermission(s.actor, p['confidential.case.read'])) return null;
  const list = await listMatters(s);
  const committee = list.filter((m) => m.viewer === 'member' && m.stage !== 'closed');
  if (committee.length === 0) return null;
  return { matters: committee.length, late: committee.filter((m) => m.clock?.late).length };
}

/**
 * The sweep: a matter whose stage is late and has not yet been escalated goes to the presiding
 * member (or whoever holds those powers for it), once per late stage, with the fixed generic text.
 * Runs on the owner connection (a job has no signed-in user), reads headers only, never words.
 */
export async function escalateLateMatters(
  db: Database,
  orgId: string,
  options: { at?: Date | undefined } = {},
): Promise<number> {
  const [org] = await db.select({ timezone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  const today = businessDate(org?.timezone ?? 'Asia/Kolkata', options.at ?? clockNow());
  const open = await db
    .select({ c: confidentialCases, st: caseState })
    .from(caseState)
    .innerJoin(confidentialCases, eq(confidentialCases.id, caseState.caseId))
    .where(eq(caseState.orgId, orgId));
  let sent = 0;
  const limits = await withScope(db, systemActor(orgId), (s) => readStageLimits(s, today));
  for (const { c: row, st } of open) {
    const clock = stageClock(row.kind as CommitteeKind, st.stage, st.stageStartedOn, today, limits);
    const mark = `${st.stage}:${st.stageStartedOn}`;
    if (!clock.late || st.escalatedFor === mark) continue;
    // The same rule as the database's: who can actually read this matter.
    const readers = await db.execute<{ user_id: string; role: string; joined_at: string }>(
      sql`select user_id, role, joined_at from conf_readers_of(${row.id}::uuid)`,
    );
    const eligible = [...readers.rows].sort(
      (a, b) =>
        Number(b.role === 'presiding') - Number(a.role === 'presiding') ||
        String(a.joined_at).localeCompare(String(b.joined_at)) ||
        a.user_id.localeCompare(b.user_id),
    );
    const presiding = eligible[0];
    if (!presiding) continue;
    await db
      .update(caseState)
      .set({ escalatedFor: mark })
      .where(inArray(caseState.caseId, [row.id]));
    await withScope(db, systemActor(orgId), (s) =>
      notify(s, {
        event: EVENTS.confidential,
        recipients: [presiding.user_id],
        vars: {},
        link: { path: CONFIDENTIAL_PATH },
      }),
    );
    sent += 1;
  }
  return sent;
}

/** The daily sweep over every organisation: how many late matters were escalated (a count, nothing more). */
export async function runConfidentialSweep(
  db: Database,
  options: { now?: Date | undefined } = {},
): Promise<{ escalated: number }> {
  const all = await db.select({ id: orgs.id }).from(orgs);
  let escalated = 0;
  for (const org of all) {
    escalated += await escalateLateMatters(db, org.id, options.now ? { at: options.now } : {});
  }
  return { escalated };
}
