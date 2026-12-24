import { readFileSync } from 'node:fs';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { hasPermission } from '@solarhr/core';
import {
  PRIORITIES,
  addAttachment,
  addEntry,
  addNote,
  advanceStage,
  assignCase,
  closeCase,
  committeeYear,
  declareConflict,
  fileAppeal,
  fileRespondentAppeal,
  getCase,
  getFaq,
  getMatter,
  helpdeskNow,
  helpdeskWork,
  listCategories,
  listChanges,
  listCommittees,
  listFaq,
  listMatters,
  myCases,
  openToMember,
  orgToday,
  proposeChange,
  queue,
  raiseCase,
  raiseMatter,
  attachmentLink,
  readersFor,
  reopenCase,
  reply,
  requestConciliation,
  resolveCase,
  saveCategory,
  saveFaq,
  searchStaffForNaming,
  searchStaffLogins,
  serveMatter,
  setHelpdeskClockOverride,
  suggestFaq,
  withdrawMatter,
} from '@solarhr/module-helpdesk';
import { authedProcedure, permissionProcedure, router } from '../trpc';

/*
 * Help cases, the FAQ, and the confidential area (WP-53). Help cases are checked by permission and
 * by the category's owner group. The confidential procedures check only that the caller may open the
 * area; which matter they may read is decided by the database (a matter they may not read is "not
 * found"). Browser tests may point HELPDESK_TEST_CLOCK_FILE at a file holding an instant (ignored in
 * production).
 */

const id = z.uuid();
const text = (max: number) => z.string().max(max);

function readTestClock(): Date {
  const file = process.env.HELPDESK_TEST_CLOCK_FILE;
  if (file) {
    try {
      const at = new Date(readFileSync(file, 'utf8').trim());
      if (!Number.isNaN(at.getTime())) return at;
    } catch {
      // No fixed time: the real clock applies.
    }
  }
  return new Date();
}
if (process.env.HELPDESK_TEST_CLOCK_FILE && process.env.NODE_ENV !== 'production') {
  setHelpdeskClockOverride(readTestClock);
}

const anyOf = (...permissions: string[]) =>
  authedProcedure.meta({ permissions }).use(({ ctx, next }) => {
    if (!permissions.some((p) => hasPermission(ctx.actor, p)))
      throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.core.accessDenied' });
    return next();
  });

const caseRaise = permissionProcedure('helpdesk.case.raise');
const caseAny = anyOf('helpdesk.case.read', 'helpdesk.case.work');
const caseMine = permissionProcedure('helpdesk.case.read');
const caseWork = permissionProcedure('helpdesk.case.work');
const categoryManage = permissionProcedure('helpdesk.category.manage');
const categoryRead = anyOf('helpdesk.case.raise', 'helpdesk.case.work', 'helpdesk.category.manage');
const faqRead = permissionProcedure('helpdesk.faq.read');
const faqManage = permissionProcedure('helpdesk.faq.manage');
const confRaise = permissionProcedure('confidential.case.raise');
const confRead = permissionProcedure('confidential.case.read');
const confRoster = anyOf('confidential.case.raise', 'confidential.committee.manage');
const committeeManage = permissionProcedure('confidential.committee.manage');

const priority = z.enum(PRIORITIES);
const kind = z.enum(['grievance', 'posh']);
const audience = z.enum(['committee', 'complainant', 'respondent']);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const cases = router({
  mine: caseMine.query(({ ctx }) => ctx.scope((s) => myCases(s))),
  queue: caseWork
    .input(
      z
        .object({
          filter: z.enum(['all', 'mine', 'unassigned', 'breaching']).optional(),
          includeDone: z.boolean().optional(),
        })
        .optional(),
    )
    .query(({ ctx, input }) => ctx.scope((s) => queue(s, input ?? {}))),
  get: caseAny
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getCase(s, input.id))),
  raise: caseRaise
    .input(
      z.object({
        categoryId: id,
        priority: priority.optional(),
        subject: text(200),
        body: text(8000),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => raiseCase(s, input))),
  reply: caseAny
    .input(z.object({ caseId: id, body: text(8000), waitForEmployee: z.boolean().optional() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => reply(s, input))),
  note: caseWork
    .input(z.object({ caseId: id, body: text(8000) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => addNote(s, input))),
  resolve: caseWork
    .input(z.object({ caseId: id, body: text(8000).optional() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => resolveCase(s, input))),
  reopen: caseAny
    .input(z.object({ caseId: id, body: text(8000) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => reopenCase(s, input))),
  close: caseAny
    .input(z.object({ caseId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => closeCase(s, input.caseId))),
  assign: caseWork
    .input(z.object({ caseId: id, ownerUserId: id.nullable(), priority: priority.optional() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => assignCase(s, input))),
  work: caseAny.query(({ ctx }) => ctx.scope((s) => helpdeskWork(s))),
});

const categories = router({
  list: categoryRead
    .input(z.object({ all: z.boolean().optional() }).optional())
    .query(({ ctx, input }) => ctx.scope((s) => listCategories(s, input ?? {}))),
  save: categoryManage
    .input(
      z.object({
        id: id.optional(),
        key: text(60),
        name: text(120),
        description: text(500).nullish(),
        ownerRoleKey: text(60),
        sensitive: z.boolean(),
        active: z.boolean(),
        sortOrder: z.number().int().min(0).max(1000).optional(),
        targets: z.array(
          z.object({
            priority,
            firstResponseHours: z.number().int().min(1).max(2000),
            resolutionHours: z.number().int().min(1).max(5000),
          }),
        ),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveCategory(s, input))),
});

const faq = router({
  list: faqRead.query(({ ctx }) => ctx.scope((s) => listFaq(s))),
  get: faqRead
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getFaq(s, input.id))),
  suggest: faqRead
    .input(z.object({ typed: text(200) }))
    .query(({ ctx, input }) => ctx.scope((s) => suggestFaq(s, input.typed))),
  save: faqManage
    .input(
      z.object({
        id: id.optional(),
        title: text(200),
        body: text(8000),
        categoryId: id.nullish(),
        keywords: text(500).optional(),
        published: z.boolean(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveFaq(s, input))),
});

const matters = router({
  list: confRead.query(({ ctx }) => ctx.scope((s) => listMatters(s))),
  get: confRead
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getMatter(s, input.id))),
  readers: confRaise
    .input(
      z.object({
        kind,
        respondents: z.array(id).max(10),
        named: z.array(id).max(10),
        aboutManager: z.boolean(),
      }),
    )
    .query(({ ctx, input }) => ctx.scope((s) => readersFor(s, input))),
  people: confRaise
    .input(z.object({ q: text(80) }))
    .query(({ ctx, input }) => ctx.scope((s) => searchStaffForNaming(s, input.q))),
  raise: confRaise
    .input(
      z.object({
        kind,
        words: text(8000),
        incidentOn: date.nullish(),
        lateReason: text(2000).nullish(),
        respondents: z.array(id).max(10),
        named: z.array(id).max(10),
        aboutManager: z.boolean(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => raiseMatter(s, input))),
  entry: confRead
    .input(
      z.object({
        matterId: id,
        kind: z.enum(['statement', 'reply', 'note', 'notice', 'decision', 'appeal']),
        body: text(8000),
        audience: z.enum(['committee', 'complainant', 'respondent', 'both']).optional(),
        recipientUserId: id.nullish(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => addEntry(s, input))),
  serve: confRead
    .input(z.object({ matterId: id, respondentUserId: id, notice: text(8000) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => serveMatter(s, input))),
  advance: confRead
    .input(z.object({ matterId: id, to: text(40), note: text(2000).optional() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        advanceStage(s, {
          matterId: input.matterId,
          to: input.to as Parameters<typeof advanceStage>[1]['to'],
          ...(input.note ? { note: input.note } : {}),
        }),
      ),
    ),
  conciliation: confRead
    .input(z.object({ matterId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => requestConciliation(s, input.matterId))),
  withdraw: confRead
    .input(z.object({ matterId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => withdrawMatter(s, input.matterId))),
  appeal: confRead
    .input(z.object({ matterId: id, words: text(8000), lateReason: text(2000).nullish() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => fileAppeal(s, input))),
  respondentAppeal: confRead
    .input(z.object({ matterId: id, words: text(8000), lateReason: text(2000).nullish() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => fileRespondentAppeal(s, input))),
  conflict: confRead
    .input(z.object({ matterId: id, reason: text(2000) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => declareConflict(s, input))),
  openToMember: confRead
    .input(z.object({ matterId: id, userId: id, reason: text(2000) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => openToMember(s, input))),
  attach: confRead
    .input(
      z.object({
        matterId: id,
        fileName: text(120),
        base64: z.string().max(7_500_000),
        audience: audience.optional(),
        recipientUserId: id.nullish(),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        addAttachment(s, {
          recipientUserId: input.recipientUserId,
          matterId: input.matterId,
          fileName: input.fileName,
          bytes: Buffer.from(input.base64, 'base64'),
          ...(input.audience ? { audience: input.audience } : {}),
        }),
      ),
    ),
  attachment: confRead
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => attachmentLink(s, input.id))),
  year: confRead
    .input(z.object({ kind, year: z.number().int().min(2000).max(2100) }))
    .query(({ ctx, input }) => ctx.scope((s) => committeeYear(s, input))),
  today: confRead.query(({ ctx }) =>
    ctx.scope(async (s) => ({ today: await orgToday(s, helpdeskNow()) })),
  ),
});

const committee = router({
  list: confRoster.query(({ ctx }) => ctx.scope((s) => listCommittees(s))),
  changes: committeeManage.query(({ ctx }) => ctx.scope((s) => listChanges(s))),
  staff: committeeManage
    .input(z.object({ q: text(80) }))
    .query(({ ctx, input }) => ctx.scope((s) => searchStaffLogins(s, input.q))),
  propose: committeeManage
    .input(
      z.object({
        committee: kind,
        change: z.enum(['add', 'remove']),
        userId: id,
        memberRole: z.enum(['presiding', 'member', 'external']).optional(),
        reason: text(500),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => proposeChange(s, input))),
});

export const helpdeskRouter = router({
  cases,
  categories,
  faq,
  confidential: router({ matters, committee }),
});
