import { z } from 'zod';
import { and, eq } from '@solarhr/db/orm';
import { ValidationError } from '@solarhr/core';
import { people } from '@solarhr/db';
import {
  careerTimeline,
  completePersonUpload,
  issueEmployeeCode,
  issueMissingEmployeeCodes,
  listBankAccounts,
  listDirectory,
  listIdentifiers,
  listPersonDocuments,
  manageableEmploymentId,
  peopleNames,
  personActivity,
  personCompleteness,
  personDocumentDetail,
  personDocumentDownload,
  personDocumentTypes,
  proposeBankAccount,
  proposeIdentifier,
  readProfile,
  recordPersonConsent,
  removeListRow,
  requestPersonUpload,
  revealBankAccount,
  revealIdentifier,
  saveListRow,
  saveNomination,
  searchPeople,
  setAddress,
  updateDetails,
  updateEmploymentDetails,
  completenessItems,
  getOvertimeClass,
  overtimeClassSchema,
  proposeOvertimeClass,
} from '@solarhr/module-people';
import { authedProcedure, permissionProcedure, router } from '../trpc';

/*
 * Employee records (WP-12). The router only moves data: scope, permissions, validation, approval
 * and audit are decided by the services in `@solarhr/module-people`. Secrets never travel back
 * except from the two reveal procedures, which are mutations (never cached) and need a reason.
 */

const id = z.uuid();
const personId = z.object({ personId: id });
const section = z.record(z.string(), z.unknown());
const listSection = z.enum(['family', 'emergency', 'education', 'experience']);
const identifierKind = z.enum(['aadhaar', 'pan', 'uan', 'esic']);

const directoryFilter = z
  .object({
    q: z.string().max(100).optional(),
    departmentIds: z.array(id).max(50).optional(),
    gradeIds: z.array(id).max(50).optional(),
    legalEntityIds: z.array(id).max(50).optional(),
    locationIds: z.array(id).max(50).optional(),
    statuses: z
      .array(z.enum(['active', 'joining', 'exited', 'no_employment']))
      .max(4)
      .optional(),
    incompleteOnly: z.boolean().optional(),
    missing: z.enum(completenessItems.map((item) => item.key) as [string, ...string[]]).optional(),
  })
  .optional();

export const peopleRouter = router({
  /** The signed-in user's own person record, if one is linked to their login. */
  mine: authedProcedure.query(async ({ ctx }) => {
    const [row] = await ctx.db
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.orgId, ctx.actor.orgId), eq(people.userId, ctx.actor.userId!)));
    return { personId: row?.id ?? null };
  }),

  directory: router({
    list: authedProcedure
      .input(directoryFilter)
      .query(({ ctx, input }) =>
        ctx.scope((s) => listDirectory(s, (input ?? {}) as Parameters<typeof listDirectory>[1])),
      ),
    /** Names for the command palette, filtered in the browser as the user types. */
    names: authedProcedure.query(({ ctx }) => ctx.scope((s) => peopleNames(s))),
    /** Server-side lookup of a few matches. */
    search: authedProcedure
      .input(z.object({ q: z.string().max(100) }))
      .query(({ ctx, input }) => ctx.scope((s) => searchPeople(s, input.q))),
  }),

  profile: router({
    get: authedProcedure
      .input(personId)
      .query(({ ctx, input }) => ctx.scope((s) => readProfile(s, input.personId))),
    updateDetails: authedProcedure
      .input(personId.extend({ values: section }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => updateDetails(s, input.personId, input.values)),
      ),
    setAddress: authedProcedure
      .input(personId.extend({ values: section }))
      .mutation(({ ctx, input }) => ctx.scope((s) => setAddress(s, input.personId, input.values))),
    saveNomination: authedProcedure
      .input(personId.extend({ values: section }))
      .mutation(async ({ ctx, input }) => {
        await ctx.scope((s) => saveNomination(s, input.personId, input.values));
        return { ok: true as const };
      }),
    saveRow: authedProcedure
      .input(personId.extend({ section: listSection, values: section }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => saveListRow(s, input.personId, input.section, input.values)),
      ),
    removeRow: authedProcedure
      .input(personId.extend({ section: listSection, rowId: id }))
      .mutation(async ({ ctx, input }) => {
        await ctx.scope((s) => removeListRow(s, input.personId, input.section, input.rowId));
        return { ok: true as const };
      }),
    completeness: authedProcedure
      .input(personId)
      .query(({ ctx, input }) => ctx.scope((s) => personCompleteness(s, input.personId))),
    timeline: authedProcedure
      .input(personId)
      .query(({ ctx, input }) => ctx.scope((s) => careerTimeline(s, input.personId))),
    activity: authedProcedure
      .input(personId)
      .query(({ ctx, input }) => ctx.scope((s) => personActivity(s, input.personId))),
  }),

  overtimeClass: router({
    get: authedProcedure
      .input(personId)
      .query(({ ctx, input }) => ctx.scope((s) => getOvertimeClass(s, input.personId))),
    propose: permissionProcedure('people.employment.manage')
      .input(overtimeClassSchema)
      .mutation(({ ctx, input }) => ctx.scope((s) => proposeOvertimeClass(s, input))),
  }),

  job: router({
    update: authedProcedure
      .input(personId.extend({ values: section }))
      .mutation(async ({ ctx, input }) => {
        await ctx.scope(async (s) => {
          const employmentId = await manageableEmploymentId(s, input.personId);
          if (!employmentId) return;
          // The exit date and reason are the exit case's now (WP-54): the job tab no longer sets them.
          const values = { ...(input.values as Record<string, unknown>) };
          delete values.exitDate;
          delete values.exitReason;
          await updateEmploymentDetails(s, employmentId, values);
        });
        return { ok: true as const };
      }),
    issueCode: authedProcedure.input(personId).mutation(({ ctx, input }) =>
      ctx.scope(async (s) => {
        const employmentId = await manageableEmploymentId(s, input.personId);
        if (!employmentId) throw new ValidationError('errors.people.noEmployment');
        return issueEmployeeCode(s, employmentId);
      }),
    ),
    issueMissingCodes: authedProcedure.mutation(({ ctx }) =>
      ctx.scope((s) => issueMissingEmployeeCodes(s)),
    ),
  }),

  identifiers: router({
    list: authedProcedure
      .input(personId)
      .query(({ ctx, input }) => ctx.scope((s) => listIdentifiers(s, input.personId))),
    propose: authedProcedure
      .input(
        personId.extend({
          kind: identifierKind,
          value: z.string().max(40),
          effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        }),
      )
      .mutation(({ ctx, input }) =>
        ctx.scope((s) =>
          proposeIdentifier(s, input.personId, {
            kind: input.kind,
            value: input.value,
            effectiveFrom: input.effectiveFrom,
          }),
        ),
      ),
    /** The full value, once, for a stated reason. A mutation so nothing caches it. */
    reveal: authedProcedure
      .input(personId.extend({ identifierId: id, reason: z.string().max(300) }))
      .mutation(async ({ ctx, input }) => ({
        value: await ctx.scope((s) =>
          revealIdentifier(s, input.personId, input.identifierId, input.reason),
        ),
      })),
  }),

  bank: router({
    list: authedProcedure
      .input(personId)
      .query(({ ctx, input }) => ctx.scope((s) => listBankAccounts(s, input.personId))),
    propose: authedProcedure
      .input(personId.extend({ values: section }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => proposeBankAccount(s, input.personId, input.values)),
      ),
    reveal: authedProcedure
      .input(personId.extend({ accountId: id, reason: z.string().max(300) }))
      .mutation(async ({ ctx, input }) => ({
        value: await ctx.scope((s) =>
          revealBankAccount(s, input.personId, input.accountId, input.reason),
        ),
      })),
  }),

  documents: router({
    types: authedProcedure
      .input(personId)
      .query(({ ctx, input }) => ctx.scope((s) => personDocumentTypes(s, input.personId))),
    list: authedProcedure
      .input(personId)
      .query(({ ctx, input }) => ctx.scope((s) => listPersonDocuments(s, input.personId))),
    detail: authedProcedure
      .input(personId.extend({ documentId: id }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => personDocumentDetail(s, input.personId, input.documentId)),
      ),
    /** Step 1 of an upload: checks, then a signed PUT URL. */
    requestUpload: authedProcedure
      .input(
        personId.extend({
          typeKey: z.string().max(60),
          documentId: id.optional(),
          title: z.string().trim().min(1).max(200),
          fileName: z.string().trim().min(1).max(200),
          mediaType: z.string().max(120),
          sizeBytes: z.number().int().positive(),
          expiresOn: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .nullish(),
        }),
      )
      .mutation(({ ctx, input }) => {
        const { personId: owner, ...rest } = input;
        return ctx.scope((s) => requestPersonUpload(s, owner, rest));
      }),
    completeUpload: authedProcedure
      .input(personId.extend({ intentId: id }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) => completePersonUpload(s, input.personId, input.intentId)),
      ),
    download: authedProcedure
      .input(personId.extend({ documentId: id, versionId: id.optional() }))
      .mutation(({ ctx, input }) =>
        ctx.scope((s) =>
          personDocumentDownload(s, input.personId, input.documentId, input.versionId),
        ),
      ),
    recordConsent: authedProcedure
      .input(
        personId.extend({ typeKey: z.string().max(60), text: z.string().trim().min(10).max(4000) }),
      )
      .mutation(({ ctx, input }) =>
        ctx.scope((s) =>
          recordPersonConsent(s, input.personId, { typeKey: input.typeKey, text: input.text }),
        ),
      ),
  }),
});
