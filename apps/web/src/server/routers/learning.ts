import { z } from 'zod';
import { COURSE_ITEM_KINDS, SESSION_MODES, TRAINING_CATEGORIES } from '@solarhr/db';
import {
  addRequirement,
  adminAssessment,
  assignablePeople,
  assignTraining,
  assignmentsOfPerson,
  cancelAssignment,
  cancelSession,
  catalogue,
  certificateDownload,
  completeCertificateUpload,
  correctCertification,
  creditAttendance,
  completeMaterialUpload,
  completeVideoUpload,
  courseView,
  decideRecord,
  endRequirement,
  endRule,
  expiryList,
  getSession,
  giveFeedback,
  grantAttempt,
  listCertificationTypes,
  listPlans,
  listProposals,
  listRequirements,
  listRules,
  listSessions,
  listSkills,
  listTrainings,
  markAttendance,
  markItemDone,
  myAssessment,
  learningWork,
  myLearning,
  nominate,
  openItem,
  passCertificate,
  personRecord,
  personScores,
  proposeCertification,
  proposeSkill,
  readSettings,
  removeCourseItem,
  requestCertificateUpload,
  requestMaterialUpload,
  requestVideoUpload,
  saveAssessment,
  saveCertificationType,
  saveCourseItem,
  savePlan,
  saveQuestion,
  saveRule,
  saveSession,
  saveSkill,
  saveTraining,
  setupOptions,
  skillMatrix,
  startAttempt,
  submitAttempt,
  syncAssignments,
  tracking,
  trackingWorkbook,
  trainerOptions,
  updateSettings,
  withdrawNomination,
  withdrawRecord,
} from '@solarhr/module-learning';
import { permissionProcedure, router } from '../trpc';

/*
 * Learning and skills (WP-52). Every procedure asks for a permission here; the module's services
 * then apply scope and ownership (a trainer is whoever the session names). This file only validates
 * the shape of the input.
 */

const self = permissionProcedure('learning.self.use');
const reader = permissionProcedure('learning.record.read');
const confirmer = permissionProcedure('learning.record.confirm');
const assigner = permissionProcedure('learning.assignment.manage');
const sessionDesk = permissionProcedure('learning.session.manage');
const admin = permissionProcedure('learning.catalogue.manage');

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const local = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
const text = (max: number) => z.string().max(max);
const ids = z.array(id).max(200);
const days = z.number().int().min(0).max(3650);
const file = z.object({
  fileName: text(200).min(1),
  mediaType: text(100).min(1),
  sizeBytes: z.number().int().positive(),
});
const recordKind = z.enum(['skill', 'certification']);

export const learningRouter = router({
  mine: self.query(({ ctx }) => ctx.scope(myLearning)),
  /** The learning card of the home: a request of its own, outside the home's query budget. */
  home: self.query(({ ctx }) => ctx.scope(learningWork)),

  catalogue: router({
    list: self.query(({ ctx }) => ctx.scope(catalogue)),
    skills: self.query(({ ctx }) => ctx.scope(listSkills)),
    certificationTypes: self.query(({ ctx }) => ctx.scope(listCertificationTypes)),
    trainings: self.query(({ ctx }) => ctx.scope(listTrainings)),
    course: self
      .input(z.object({ trainingId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => courseView(s, input.trainingId))),
    openItem: self
      .input(z.object({ itemId: id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => openItem(s, input.itemId))),
    itemDone: self
      .input(z.object({ itemId: id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => markItemDone(s, input.itemId))),
  }),

  record: router({
    levels: self.query(({ ctx }) =>
      ctx.scope(async (s) => (await readSettings(s))?.skillLevels ?? []),
    ),
    get: self
      .input(z.object({ personId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => personRecord(s, input.personId))),
    assignments: self
      .input(z.object({ personId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => assignmentsOfPerson(s, input.personId))),
    scores: self
      .input(z.object({ personId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => personScores(s, input.personId))),
    proposeSkill: self
      .input(
        z.object({
          personId: id,
          skillId: id,
          level: z.number().int().min(1).max(20),
          note: text(500),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => proposeSkill(s, input))),
    proposeCertification: self
      .input(
        z.object({
          personId: id,
          certificationTypeId: id,
          issuer: text(200),
          certificateNumber: text(100),
          issuedOn: date,
          expiresOn: date.nullable(),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => proposeCertification(s, input))),
    requestUpload: self
      .input(file.extend({ certificationId: id }))
      .mutation(({ ctx, input: { certificationId, ...rest } }) =>
        ctx.scope((s) => requestCertificateUpload(s, certificationId, rest)),
      ),
    completeUpload: self
      .input(z.object({ certificationId: id, intentId: id }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => completeCertificateUpload(s, input.certificationId, input.intentId)),
      ),
    download: self
      .input(z.object({ certificationId: id }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => certificateDownload(s, input.certificationId)),
      ),
    withdraw: self
      .input(z.object({ kind: recordKind, id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => withdrawRecord(s, input.kind, input.id))),
    correct: confirmer
      .input(
        z.object({
          id,
          issuer: text(200),
          certificateNumber: text(100),
          issuedOn: date,
          expiresOn: date.nullable(),
          reason: text(500),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => correctCertification(s, input))),
    proposals: confirmer.query(({ ctx }) => ctx.scope(listProposals)),
    decide: confirmer
      .input(
        z.object({
          kind: recordKind,
          id,
          confirm: z.boolean(),
          note: text(500),
          documentId: id.nullable(),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => decideRecord(s, input))),
    expiry: reader.query(({ ctx }) => ctx.scope(expiryList)),
    matrix: reader
      .input(z.object({ departmentId: id.optional() }))
      .query(({ ctx, input }) => ctx.scope((s) => skillMatrix(s, input))),
  }),

  assignments: router({
    tracking: reader
      .input(z.object({ view: z.enum(['team', 'company']), trainingId: id.optional() }))
      .query(({ ctx, input }) => ctx.scope((s) => tracking(s, input))),
    export: reader
      .input(z.object({ view: z.enum(['team', 'company']), trainingId: id.optional() }))
      .mutation(({ ctx, input }) => ctx.scope((s) => trackingWorkbook(s, input))),
    people: assigner.query(({ ctx }) => ctx.scope(assignablePeople)),
    assign: assigner
      .input(z.object({ personIds: ids.min(1), trainingId: id, dueOn: date }))
      .mutation(({ ctx, input }) => ctx.scope((s) => assignTraining(s, input))),
    grantAttempt: admin
      .input(z.object({ assignmentId: id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => grantAttempt(s, input.assignmentId))),
    creditAttendance: sessionDesk
      .input(z.object({ assignmentId: id, sessionId: id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => creditAttendance(s, input))),
    cancel: assigner
      .input(z.object({ id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => cancelAssignment(s, input.id))),
  }),

  sessions: router({
    list: self
      .input(z.object({ from: date, to: date, trainingId: id.optional() }))
      .query(({ ctx, input }) => ctx.scope((s) => listSessions(s, input))),
    get: self
      .input(z.object({ id }))
      .query(({ ctx, input }) => ctx.scope((s) => getSession(s, input.id))),
    nominate: self
      .input(z.object({ sessionId: id, personIds: ids.min(1) }))
      .mutation(({ ctx, input }) => ctx.scope((s) => nominate(s, input))),
    withdraw: self
      .input(z.object({ sessionId: id, personId: id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => withdrawNomination(s, input))),
    attendance: self
      .input(
        z.object({
          sessionId: id,
          marks: z
            .array(
              z.object({ personId: id, attendance: z.enum(['attended', 'absent']).nullable() }),
            )
            .min(1)
            .max(200),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => markAttendance(s, input))),
    feedback: self
      .input(
        z.object({ sessionId: id, rating: z.number().int().min(1).max(5), comment: text(1000) }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => giveFeedback(s, input))),
    trainers: sessionDesk.query(({ ctx }) => ctx.scope(trainerOptions)),
    save: sessionDesk
      .input(
        z.object({
          id: id.optional(),
          trainingId: id,
          mode: z.enum(SESSION_MODES),
          startsLocal: local,
          endsLocal: local,
          trainerPersonId: id.nullable(),
          trainerName: text(200),
          place: text(200),
          link: text(500),
          seats: z.number().int().min(1).max(1000),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => saveSession(s, input))),
    cancel: sessionDesk
      .input(z.object({ id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => cancelSession(s, input.id))),
  }),

  assessment: router({
    mine: self
      .input(z.object({ trainingId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => myAssessment(s, input.trainingId))),
    start: self
      .input(z.object({ trainingId: id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => startAttempt(s, input.trainingId))),
    submit: self
      .input(
        z.object({
          attemptId: id,
          answers: z.record(id, z.array(text(10)).max(20)),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => submitAttempt(s, input))),
    certificate: self
      .input(z.object({ attemptId: id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => passCertificate(s, input.attemptId))),
  }),

  setup: router({
    options: admin.query(({ ctx }) => ctx.scope(setupOptions)),
    settings: admin.query(({ ctx }) => ctx.scope(readSettings)),
    saveSettings: admin
      .input(
        z.object({
          certReminderDays: z.array(days).max(10),
          dueSoonDays: days,
          renewalLeadDays: days,
          overdueRepeatDays: z.number().int().min(1).max(365),
          creditMonths: z.number().int().min(1).max(120),
          skillLevels: z.array(text(40)).min(2).max(10),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => updateSettings(s, input))),
    saveSkill: admin
      .input(
        z.object({
          id: id.optional(),
          name: text(120),
          category: text(60),
          description: text(500),
          active: z.boolean(),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => saveSkill(s, input))),
    saveCertificationType: admin
      .input(
        z.object({
          id: id.optional(),
          name: text(120),
          description: text(500),
          defaultIssuer: text(200),
          validityMonths: z.number().int().min(1).max(600).nullable(),
          safetyCritical: z.boolean(),
          requiresDocument: z.boolean(),
          active: z.boolean(),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => saveCertificationType(s, input))),
    saveTraining: admin
      .input(
        z.object({
          id: id.optional(),
          name: text(160),
          category: z.enum(TRAINING_CATEGORIES),
          description: text(1000),
          active: z.boolean(),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => saveTraining(s, input))),
    requirements: admin.query(({ ctx }) => ctx.scope(listRequirements)),
    addRequirement: admin
      .input(
        z.object({
          positionId: id,
          certificationTypeId: id.nullable(),
          skillId: id.nullable(),
          minLevel: z.number().int().min(1).max(20).nullable(),
          effectiveFrom: date,
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => addRequirement(s, input))),
    endRequirement: admin
      .input(z.object({ id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => endRequirement(s, input.id))),
    rules: admin.query(({ ctx }) => ctx.scope(listRules)),
    saveRule: admin
      .input(
        z.object({
          replaces: id.optional(),
          name: text(160),
          trainingId: id,
          gradeIds: ids,
          departmentIds: ids,
          positionIds: ids,
          locationIds: ids,
          legalEntityIds: ids,
          joinersOnly: z.boolean(),
          dueDays: days,
          joinerDueDays: days.nullable(),
          repeatMonths: z.number().int().min(1).max(120).nullable(),
          effectiveFrom: date,
        }),
      )
      .mutation(({ ctx, input }) =>
        ctx.scope(async (s) => {
          const saved = await saveRule(s, input);
          // Assigned straight away, not only at the worker's next run.
          await syncAssignments(s);
          return saved;
        }),
      ),
    endRule: admin.input(z.object({ id })).mutation(({ ctx, input }) =>
      ctx.scope(async (s) => {
        await endRule(s, input.id);
        await syncAssignments(s);
      }),
    ),
    saveItem: admin
      .input(
        z.object({
          id: id.optional(),
          trainingId: id,
          kind: z.enum(COURSE_ITEM_KINDS),
          title: text(160),
          url: text(1000).nullable(),
          sortOrder: z.number().int().min(0).max(1000),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => saveCourseItem(s, input))),
    removeItem: admin
      .input(z.object({ id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => removeCourseItem(s, input.id))),
    requestMaterial: admin
      .input(file.extend({ itemId: id }))
      .mutation(({ ctx, input: { itemId, ...rest } }) =>
        ctx.scope((s) => requestMaterialUpload(s, itemId, rest)),
      ),
    completeMaterial: admin
      .input(z.object({ itemId: id, intentId: id }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => completeMaterialUpload(s, input.itemId, input.intentId)),
      ),
    requestVideo: admin
      .input(file.extend({ itemId: id }))
      .mutation(({ ctx, input: { itemId, ...rest } }) =>
        ctx.scope((s) => requestVideoUpload(s, itemId, rest)),
      ),
    completeVideo: admin
      .input(z.object({ itemId: id, key: text(300), mediaType: text(100) }))
      .mutation(({ ctx, input: { itemId, ...rest } }) =>
        ctx.scope((s) => completeVideoUpload(s, itemId, rest)),
      ),
    plans: admin.query(({ ctx }) => ctx.scope(listPlans)),
    savePlan: admin
      .input(
        z.object({
          id: id.optional(),
          name: text(160),
          gradeIds: ids,
          positionIds: ids,
          trainingIds: ids,
          active: z.boolean(),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => savePlan(s, input))),
    assessment: admin
      .input(z.object({ trainingId: id }))
      .query(({ ctx, input }) => ctx.scope((s) => adminAssessment(s, input.trainingId))),
    saveAssessment: admin
      .input(
        z.object({
          trainingId: id,
          passPercent: z.number().int().min(1).max(100),
          attemptsAllowed: z.number().int().min(1).max(20),
          active: z.boolean(),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => saveAssessment(s, input))),
    saveQuestion: admin
      .input(
        z.object({
          id: id.optional(),
          trainingId: id,
          text: text(1000),
          options: z.array(text(300)).min(2).max(8),
          correct: z.array(z.number().int().min(0).max(7)).min(1).max(8),
          sortOrder: z.number().int().min(0).max(1000),
          active: z.boolean(),
        }),
      )
      .mutation(({ ctx, input }) => ctx.scope((s) => saveQuestion(s, input))),
  }),
});
