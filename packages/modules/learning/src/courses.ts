import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray } from '@solarhr/db/orm';
import {
  documentUploadIntents,
  learningAssessments,
  learningCourseItems,
  learningItemProgress,
  learningPlans,
  learningTrainings,
  type COURSE_ITEM_KINDS,
} from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import {
  completeUpload,
  requestDownload,
  requestUpload,
  type DocumentDeps,
} from '@solarhr/core/documents';
import { getObjectStore } from '@solarhr/core/storage';
import {
  AUDIT,
  COURSE_ITEM_OWNER,
  MATERIAL_DOCUMENT_TYPE,
  MAX_VIDEO_BYTES,
  VIDEO_MEDIA_TYPES,
  VIDEO_PREFIX,
} from './constants';
import {
  audit,
  orgToday,
  ownPerson,
  ownPersonOrNull,
  requirePermission,
  seatedPeople,
  trustedSession,
  requireOrgWide,
  holdsOrgWide,
} from './context';
import { findTraining, listTrainings, type TrainingCategory, type TrainingRow } from './catalogue';
import { assignmentsOf, completeAssignment, type AssignmentView } from './assignments';
import { learningPermissions as p } from './permissions';
import { now as clockNow } from './clock';

export type CourseItemKind = (typeof COURSE_ITEM_KINDS)[number];
type ItemRow = typeof learningCourseItems.$inferSelect;

export interface CourseItemView {
  id: string;
  kind: CourseItemKind;
  title: string;
  /** The address of a link or a linked video; files are opened through `openItem`. */
  url: string | null;
  hasFile: boolean;
  done: boolean;
}

export interface CourseView {
  training: {
    id: string;
    name: string;
    category: TrainingCategory;
    description: string;
    active: boolean;
  };
  items: CourseItemView[];
  doneCount: number;
  assessed: boolean;
  assignment: AssignmentView | null;
  canEdit: boolean;
}

async function itemsOf(s: ScopedSession, trainingId: string): Promise<ItemRow[]> {
  return s.tx
    .select()
    .from(learningCourseItems)
    .where(
      and(
        eq(learningCourseItems.orgId, s.actor.orgId),
        eq(learningCourseItems.trainingId, trainingId),
        eq(learningCourseItems.active, true),
      ),
    )
    .orderBy(asc(learningCourseItems.sortOrder), asc(learningCourseItems.createdAt));
}

/** What the person has finished: for an assignment, only what was finished while it was in hand. */
async function progressOf(
  s: ScopedSession,
  personId: string,
  itemIds: string[],
  assignmentId: string | null,
): Promise<Set<string>> {
  if (itemIds.length === 0) return new Set();
  const rows = await s.tx
    .select({ itemId: learningItemProgress.itemId })
    .from(learningItemProgress)
    .where(
      and(
        eq(learningItemProgress.orgId, s.actor.orgId),
        eq(learningItemProgress.personId, personId),
        inArray(learningItemProgress.itemId, itemIds),
        ...(assignmentId ? [eq(learningItemProgress.assignmentId, assignmentId)] : []),
      ),
    );
  return new Set(rows.map((r) => r.itemId));
}

/** The latest round of the training the person has. */
async function assignmentInHand(
  s: ScopedSession,
  personId: string,
  trainingId: string,
): Promise<AssignmentView | null> {
  const mine = await assignmentsOf(s, [personId]);
  return (
    mine.filter((a) => a.trainingId === trainingId).sort((a, b) => b.cycle - a.cycle)[0] ?? null
  );
}

async function hasAssessment(s: ScopedSession, trainingId: string): Promise<boolean> {
  const [row] = await s.tx
    .select({ id: learningAssessments.id })
    .from(learningAssessments)
    .where(
      and(
        eq(learningAssessments.orgId, s.actor.orgId),
        eq(learningAssessments.trainingId, trainingId),
        eq(learningAssessments.active, true),
      ),
    );
  return Boolean(row);
}

export interface CatalogueEntry {
  id: string;
  name: string;
  category: TrainingCategory;
  description: string;
  items: number;
  assessed: boolean;
  active: boolean;
}

/** The catalogue of trainings; retired ones only for whoever sets it up. */
export async function catalogue(s: ScopedSession): Promise<CatalogueEntry[]> {
  requirePermission(s, p['learning.self.use']);
  const manage = canManage(s);
  const trainings = await listTrainings(s);
  const items = await s.tx
    .select({ trainingId: learningCourseItems.trainingId })
    .from(learningCourseItems)
    .where(and(eq(learningCourseItems.orgId, s.actor.orgId), eq(learningCourseItems.active, true)));
  const tests = await s.tx
    .select({ trainingId: learningAssessments.trainingId })
    .from(learningAssessments)
    .where(and(eq(learningAssessments.orgId, s.actor.orgId), eq(learningAssessments.active, true)));
  return trainings
    .filter((t: TrainingRow) => manage || t.active)
    .map((t) => ({
      id: t.id,
      name: t.name,
      category: t.category as TrainingCategory,
      description: t.description,
      items: items.filter((i) => i.trainingId === t.id).length,
      assessed: tests.some((a) => a.trainingId === t.id),
      active: t.active,
    }));
}

const canManage = (s: ScopedSession): boolean => holdsOrgWide(s, p['learning.catalogue.manage']);

export async function courseView(s: ScopedSession, trainingId: string): Promise<CourseView> {
  requirePermission(s, p['learning.self.use']);
  const training = await findTraining(s, trainingId);
  const manage = canManage(s);
  if (!training.active && !manage) throw new NotFoundError();
  const items = await itemsOf(s, trainingId);
  const own = await ownPersonOrNull(s);
  const assignment = own ? await assignmentInHand(s, own.personId, trainingId) : null;
  const done = own
    ? await progressOf(
        s,
        own.personId,
        items.map((i) => i.id),
        assignment?.id ?? null,
      )
    : new Set<string>();
  return {
    training: {
      id: training.id,
      name: training.name,
      category: training.category as TrainingCategory,
      description: training.description,
      active: training.active,
    },
    items: items.map((item) => ({
      id: item.id,
      kind: item.kind as CourseItemKind,
      title: item.title,
      url: item.url,
      hasFile: item.documentId !== null || item.storageKey !== null,
      done: done.has(item.id),
    })),
    doneCount: done.size,
    assessed: await hasAssessment(s, trainingId),
    assignment,
    canEdit: manage,
  };
}

export interface CourseItemInput {
  id?: string | undefined;
  trainingId: string;
  kind: CourseItemKind;
  title: string;
  url: string | null;
  sortOrder: number;
}

export async function saveCourseItem(
  s: ScopedSession,
  input: CourseItemInput,
): Promise<{ id: string }> {
  requireOrgWide(s, p['learning.catalogue.manage']);
  await findTraining(s, input.trainingId);
  const title = input.title.trim();
  if (!title) throw new ValidationError('errors.learning.nameRequired');
  const linked = input.kind === 'link' || input.kind === 'video_link';
  const url = linked ? (input.url ?? '').trim() : null;
  // Only secure web addresses: a `javascript:` or `data:` address would run in the reader's session.
  if (linked && !/^https:\/\/[^\s]+$/i.test(url!)) {
    throw new ValidationError('errors.learning.badLink');
  }
  const values = { kind: input.kind, title, url, sortOrder: input.sortOrder };
  let id = input.id;
  if (id) {
    const [row] = await s.tx
      .update(learningCourseItems)
      .set({ ...values, updatedBy: s.actor.userId })
      .where(and(eq(learningCourseItems.orgId, s.actor.orgId), eq(learningCourseItems.id, id)))
      .returning({ id: learningCourseItems.id });
    if (!row) throw new NotFoundError();
  } else {
    const [row] = await s.tx
      .insert(learningCourseItems)
      .values({
        orgId: s.actor.orgId,
        trainingId: input.trainingId,
        ...values,
        createdBy: s.actor.userId,
      })
      .returning({ id: learningCourseItems.id });
    id = row!.id;
  }
  await audit(s, input.id ? 'update' : 'create', AUDIT.courseItem, id, {
    trainingId: input.trainingId,
    kind: input.kind,
  });
  return { id };
}

async function findItem(s: ScopedSession, id: string): Promise<ItemRow> {
  const [row] = await s.tx
    .select()
    .from(learningCourseItems)
    .where(and(eq(learningCourseItems.orgId, s.actor.orgId), eq(learningCourseItems.id, id)));
  if (!row) throw new NotFoundError();
  return row;
}

export async function removeCourseItem(s: ScopedSession, id: string): Promise<void> {
  requireOrgWide(s, p['learning.catalogue.manage']);
  const item = await findItem(s, id);
  await s.tx
    .update(learningCourseItems)
    .set({ active: false, updatedBy: s.actor.userId })
    .where(eq(learningCourseItems.id, id));
  await audit(s, 'remove', AUDIT.courseItem, id, { trainingId: item.trainingId });
}

export interface MaterialFile {
  fileName: string;
  mediaType: string;
  sizeBytes: number;
}

/** Step 1 of uploading a document item's file (the document store). */
export async function requestMaterialUpload(
  s: ScopedSession,
  itemId: string,
  file: MaterialFile,
  deps: DocumentDeps = {},
) {
  requireOrgWide(s, p['learning.catalogue.manage']);
  const item = await findItem(s, itemId);
  if (item.kind !== 'document') throw new ValidationError('errors.learning.badItem');
  return requestUpload(
    s,
    {
      typeKey: MATERIAL_DOCUMENT_TYPE,
      ownerEntityType: COURSE_ITEM_OWNER,
      ownerEntityId: item.id,
      subjectUserId: null,
      legalEntityId: null,
      departmentId: null,
      title: item.title,
      fileName: file.fileName,
      mediaType: file.mediaType,
      sizeBytes: file.sizeBytes,
      expiresOn: null,
    },
    deps,
  );
}

export async function completeMaterialUpload(
  s: ScopedSession,
  itemId: string,
  intentId: string,
  deps: DocumentDeps = {},
): Promise<void> {
  requireOrgWide(s, p['learning.catalogue.manage']);
  const item = await findItem(s, itemId);
  const [intent] = await s.tx
    .select({
      ownerId: documentUploadIntents.ownerEntityId,
      ownerType: documentUploadIntents.ownerEntityType,
    })
    .from(documentUploadIntents)
    .where(
      and(eq(documentUploadIntents.orgId, s.actor.orgId), eq(documentUploadIntents.id, intentId)),
    );
  if (!intent || intent.ownerId !== item.id || intent.ownerType !== COURSE_ITEM_OWNER) {
    throw new NotFoundError();
  }
  const result = await completeUpload(s, intentId, deps);
  if (result.status === 'rejected') throw new ValidationError(result.code);
  await s.tx
    .update(learningCourseItems)
    .set({ documentId: result.document.id, updatedBy: s.actor.userId })
    .where(eq(learningCourseItems.id, item.id));
  await audit(s, 'attach', AUDIT.courseItem, item.id);
}

const videoPrefix = (s: ScopedSession, itemId: string) =>
  `${VIDEO_PREFIX}${s.actor.orgId}/${itemId}/`;

/** What a file really is, from its first bytes (the client's word is not enough). */
export function looksLikeVideo(bytes: Uint8Array, mediaType: string): boolean {
  if (mediaType === 'video/mp4') {
    return Buffer.from(bytes.subarray(4, 8)).toString('latin1') === 'ftyp';
  }
  if (mediaType === 'video/webm') {
    return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
  }
  return false;
}

/**
 * Step 1 of uploading a video. Videos are not a document type of the document store, so the file
 * goes under this module's own key in the object store, named by the item. It is played by the
 * browser as it is: no transcoding, no streaming service, no third-party player, no virus scan.
 */
export async function requestVideoUpload(
  s: ScopedSession,
  itemId: string,
  file: MaterialFile,
  deps: DocumentDeps = {},
): Promise<{ key: string; url: string; headers: Record<string, string> }> {
  requireOrgWide(s, p['learning.catalogue.manage']);
  const item = await findItem(s, itemId);
  if (item.kind !== 'video_file') throw new ValidationError('errors.learning.badItem');
  if (!(VIDEO_MEDIA_TYPES as readonly string[]).includes(file.mediaType)) {
    throw new ValidationError('errors.learning.videoType');
  }
  if (!Number.isInteger(file.sizeBytes) || file.sizeBytes < 1 || file.sizeBytes > MAX_VIDEO_BYTES) {
    throw new ValidationError('errors.learning.videoSize');
  }
  const key = `${videoPrefix(s, item.id)}${randomUUID()}`;
  const url = await (deps.store ?? getObjectStore()).presignPut(key, {
    expiresInSeconds: 600,
    contentType: file.mediaType,
    contentLength: file.sizeBytes,
  });
  return { key, url, headers: { 'content-type': file.mediaType } };
}

export async function completeVideoUpload(
  s: ScopedSession,
  itemId: string,
  input: { key: string; mediaType: string },
  deps: DocumentDeps = {},
): Promise<void> {
  requireOrgWide(s, p['learning.catalogue.manage']);
  const item = await findItem(s, itemId);
  // Only a key this item was given: nobody can point an item at another file of the store.
  if (item.kind !== 'video_file' || !input.key.startsWith(videoPrefix(s, item.id))) {
    throw new NotFoundError();
  }
  const store = deps.store ?? getObjectStore();
  const head = await store.head(input.key);
  if (!head) throw new ValidationError('errors.documents.missingObject');
  const reject = async (code: string) => {
    await store.delete(input.key).catch(() => undefined);
    throw new ValidationError(code);
  };
  if (head.size > MAX_VIDEO_BYTES) await reject('errors.learning.videoSize');
  const bytes = await store.get(input.key);
  if (!bytes || !looksLikeVideo(bytes, input.mediaType)) await reject('errors.learning.videoType');
  await s.tx
    .update(learningCourseItems)
    .set({ storageKey: input.key, mediaType: input.mediaType, updatedBy: s.actor.userId })
    .where(eq(learningCourseItems.id, item.id));
  await audit(s, 'attach', AUDIT.courseItem, item.id);
}

/** Where an item's content is: a web address, or a short-lived link to the file. */
export async function openItem(
  s: ScopedSession,
  itemId: string,
  deps: DocumentDeps = {},
): Promise<{ kind: CourseItemKind; url: string }> {
  requirePermission(s, p['learning.self.use']);
  const item = await findItem(s, itemId);
  const training = await findTraining(s, item.trainingId);
  const manage = canManage(s);
  if ((!item.active || !training.active) && !manage) throw new NotFoundError();
  const kind = item.kind as CourseItemKind;
  if (kind === 'document') {
    if (!item.documentId) throw new NotFoundError('errors.learning.noFile');
    const file = await requestDownload(trustedSession(s), item.documentId, {}, deps);
    return { kind, url: file.url };
  }
  if (kind === 'video_file') {
    if (!item.storageKey) throw new NotFoundError('errors.learning.noFile');
    const url = await (deps.store ?? getObjectStore()).presignGet(item.storageKey, {
      expiresInSeconds: 3600,
      fileName: `${item.title}.${item.mediaType === 'video/webm' ? 'webm' : 'mp4'}`,
      contentType: item.mediaType ?? 'video/mp4',
    });
    return { kind, url };
  }
  return { kind, url: item.url! };
}

/**
 * The person says they have finished an item. When every item of the course is done and it has no
 * assessment, the training's open assignment is complete.
 */
export async function markItemDone(
  s: ScopedSession,
  itemId: string,
): Promise<{ completed: boolean }> {
  requirePermission(s, p['learning.self.use']);
  const own = await ownPerson(s);
  const item = await findItem(s, itemId);
  if (!item.active) throw new ConflictError('errors.learning.notInCatalogue');
  const inHand = await assignmentInHand(s, own.personId, item.trainingId);
  const assignmentId = inHand?.id ?? null;
  await s.tx
    .insert(learningItemProgress)
    .values({
      orgId: s.actor.orgId,
      personId: own.personId,
      itemId,
      assignmentId,
      completedAt: clockNow(),
    })
    .onConflictDoUpdate({
      target: [
        learningItemProgress.orgId,
        learningItemProgress.personId,
        learningItemProgress.itemId,
      ],
      set: { assignmentId, completedAt: clockNow() },
    });
  const items = await itemsOf(s, item.trainingId);
  const done = await progressOf(
    s,
    own.personId,
    items.map((i) => i.id),
    assignmentId,
  );
  if (done.size < items.length || (await hasAssessment(s, item.trainingId))) {
    return { completed: false };
  }
  const assignment = await completeAssignment(s, {
    personId: own.personId,
    trainingId: item.trainingId,
    on: await orgToday(s),
    kind: 'course',
    ref: itemId,
  });
  return { completed: assignment !== null };
}

export interface PlanView {
  id: string;
  name: string;
  gradeIds: string[];
  positionIds: string[];
  trainingIds: string[];
  active: boolean;
}

export async function listPlans(s: ScopedSession): Promise<PlanView[]> {
  requireOrgWide(s, p['learning.catalogue.manage']);
  return s.tx
    .select()
    .from(learningPlans)
    .where(eq(learningPlans.orgId, s.actor.orgId))
    .orderBy(asc(learningPlans.name));
}

export interface PlanInput extends Omit<PlanView, 'id'> {
  id?: string | undefined;
}

export async function savePlan(s: ScopedSession, input: PlanInput): Promise<{ id: string }> {
  requireOrgWide(s, p['learning.catalogue.manage']);
  const { id, ...rest } = input;
  const values = { ...rest, name: rest.name.trim() };
  if (!values.name) throw new ValidationError('errors.learning.nameRequired');
  if (values.trainingIds.length === 0 || (!values.gradeIds.length && !values.positionIds.length)) {
    throw new ValidationError('errors.learning.badPlan');
  }
  const [row] = id
    ? await s.tx
        .update(learningPlans)
        .set({ ...values, updatedBy: s.actor.userId })
        .where(and(eq(learningPlans.orgId, s.actor.orgId), eq(learningPlans.id, id)))
        .returning({ id: learningPlans.id })
    : await s.tx
        .insert(learningPlans)
        .values({ orgId: s.actor.orgId, ...values, createdBy: s.actor.userId })
        .returning({ id: learningPlans.id });
  if (!row) throw new NotFoundError();
  await audit(s, id ? 'update' : 'create', AUDIT.plan, row.id, values);
  return row;
}

export interface MyPlan {
  id: string;
  name: string;
  trainings: { id: string; name: string; done: boolean }[];
}

/** The plans for the signed-in person's grade or seat, with what they have already finished. */
export async function myPlans(s: ScopedSession): Promise<MyPlan[]> {
  requirePermission(s, p['learning.self.use']);
  const own = await ownPersonOrNull(s);
  if (!own) return [];
  const seat = (await seatedPeople(s, await orgToday(s))).get(own.personId);
  if (!seat) return [];
  const plans = await s.tx
    .select()
    .from(learningPlans)
    .where(and(eq(learningPlans.orgId, s.actor.orgId), eq(learningPlans.active, true)));
  const mine = plans.filter(
    (plan) => plan.gradeIds.includes(seat.gradeId) || plan.positionIds.includes(seat.positionId),
  );
  if (mine.length === 0) return [];
  const trainings = await s.tx
    .select({ id: learningTrainings.id, name: learningTrainings.name })
    .from(learningTrainings)
    .where(and(eq(learningTrainings.orgId, s.actor.orgId), eq(learningTrainings.active, true)));
  const name = new Map(trainings.map((t) => [t.id, t.name]));
  const done = new Set(
    (await assignmentsOf(s, [own.personId])).filter((a) => a.completedOn).map((a) => a.trainingId),
  );
  return mine.map((plan) => ({
    id: plan.id,
    name: plan.name,
    trainings: plan.trainingIds
      .filter((id) => name.has(id))
      .map((id) => ({ id, name: name.get(id)!, done: done.has(id) })),
  }));
}
