import { z } from 'zod';
import {
  answerInput,
  caseOfChange,
  changeInput,
  clearTypedExitDate,
  clearanceQueue,
  decideInput,
  dismissProposal,
  exitCandidates,
  exitOfPerson,
  exitOptions,
  openExit,
  interviewFor,
  letterLink,
  listExits,
  myExit,
  noticeChoices,
  noticeChoicesInput,
  overrideClearance,
  prepareInput,
  prepareLetters,
  raiseExit,
  raiseInput,
  rehireInput,
  reopenSettlementFor,
  resign,
  resignInput,
  resubmitExit,
  resumeExit,
  resumeInput,
  closeSentBack,
  openExitAssetClearance,
  restoreAccessAfterReinstatement,
  decideExit,
  requestChange,
  setRehire,
  signatories,
  signInput,
  signLetter,
  signOffInput,
  signOffItem,
  submitInterview,
  withdrawChange,
  withdrawExit,
} from '@solarhr/module-offboarding';
import { authedProcedure, router } from '../trpc';

/*
 * Offboarding (WP-54, OFF-01..06). The router only moves data: permission, scope, approval and
 * audit are the services'. `mine.*` reach only the signed-in person's own exit.
 */

const id = z.uuid();
const caseId = z.object({ caseId: id });
const ok = { ok: true as const };
const reason = z.string().trim().min(3).max(500);

const mine = router({
  get: authedProcedure.query(({ ctx }) => ctx.scope((s) => myExit(s))),
  resign: authedProcedure
    .input(resignInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => resign(s, input))),
  withdraw: authedProcedure.input(caseId).mutation(async ({ ctx, input }) => {
    await ctx.scope((s) => withdrawExit(s, input.caseId));
    return ok;
  }),
  interview: authedProcedure
    .input(caseId)
    .query(({ ctx, input }) => ctx.scope((s) => interviewFor(s, input.caseId))),
  answer: authedProcedure.input(answerInput).mutation(async ({ ctx, input }) => {
    await ctx.scope((s) => submitInterview(s, input));
    return ok;
  }),
  letter: authedProcedure
    .input(z.object({ letterId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => letterLink(s, input.letterId))),
});

export const offboardingRouter = router({
  mine,
  list: authedProcedure
    .input(z.object({ show: z.enum(['open', 'all']).optional() }).optional())
    .query(({ ctx, input }) => ctx.scope((s) => listExits(s, input ?? {}))),
  get: authedProcedure
    .input(caseId)
    .query(({ ctx, input }) => ctx.scope((s) => openExit(s, input.caseId))),
  noticeChoices: authedProcedure
    .input(noticeChoicesInput)
    .query(({ ctx, input }) => ctx.scope((s) => noticeChoices(s, input))),
  forPerson: authedProcedure
    .input(z.object({ personId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => exitOfPerson(s, input.personId))),
  options: authedProcedure
    .input(z.object({ personId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => exitOptions(s, input))),
  candidates: authedProcedure
    .input(z.object({ q: z.string().max(60) }))
    .query(({ ctx, input }) => ctx.scope((s) => exitCandidates(s, input.q))),
  raise: authedProcedure
    .input(raiseInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => raiseExit(s, input))),
  decide: authedProcedure.input(decideInput).mutation(async ({ ctx, input }) => {
    await ctx.scope((s) => decideExit(s, input));
    return ok;
  }),
  resubmit: authedProcedure
    .input(
      caseId.extend({
        lastDay: z.string().date().nullish(),
        releaseReason: z.string().trim().max(300).nullish(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => resubmitExit(s, input));
      return ok;
    }),
  withdraw: authedProcedure
    // The reason is asked of HR ending a set-aside request; the service holds the rule.
    .input(caseId.extend({ reason: z.string().max(1000).optional() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => withdrawExit(s, input.caseId, input.reason));
      return ok;
    }),
  resume: authedProcedure.input(resumeInput).mutation(async ({ ctx, input }) => {
    await ctx.scope((s) => resumeExit(s, input));
    return ok;
  }),
  close: authedProcedure.input(caseId.extend({ reason })).mutation(async ({ ctx, input }) => {
    await ctx.scope((s) => closeSentBack(s, input));
    return ok;
  }),
  dismiss: authedProcedure.input(caseId.extend({ reason })).mutation(async ({ ctx, input }) => {
    await ctx.scope((s) => dismissProposal(s, input));
    return ok;
  }),
  change: router({
    request: authedProcedure
      .input(changeInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => requestChange(s, input))),
    withdraw: authedProcedure.input(z.object({ changeId: id })).mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => withdrawChange(s, input.changeId));
      return ok;
    }),
    caseOf: authedProcedure
      .input(z.object({ changeId: id }))
      .query(({ ctx, input }) =>
        ctx.scope(async (s) => ({ caseId: await caseOfChange(s, input.changeId) })),
      ),
  }),
  clearance: router({
    queue: authedProcedure.query(({ ctx }) => ctx.scope((s) => clearanceQueue(s))),
    signOff: authedProcedure.input(signOffInput).mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => signOffItem(s, input));
      return ok;
    }),
    assets: authedProcedure
      .input(caseId)
      .mutation(({ ctx, input }) => ctx.scope((s) => openExitAssetClearance(s, input.caseId))),
    override: authedProcedure.input(caseId.extend({ reason })).mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => overrideClearance(s, input));
      return ok;
    }),
  }),
  restoreAccess: authedProcedure
    .input(caseId.extend({ reason }))
    .mutation(({ ctx, input }) => ctx.scope((s) => restoreAccessAfterReinstatement(s, input))),
  clearTypedExit: authedProcedure
    .input(z.object({ personId: id, reason }))
    .mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => clearTypedExitDate(s, input));
      return ok;
    }),
  settlement: router({
    open: authedProcedure.input(caseId).mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => reopenSettlementFor(s, input.caseId));
      return ok;
    }),
  }),
  letters: router({
    signatories: authedProcedure
      .input(caseId)
      .query(({ ctx, input }) => ctx.scope((s) => signatories(s, input.caseId))),
    prepare: authedProcedure
      .input(prepareInput)
      .mutation(({ ctx, input }) => ctx.scope((s) => prepareLetters(s, input))),
    sign: authedProcedure.input(signInput).mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => signLetter(s, input));
      return ok;
    }),
    link: authedProcedure
      .input(z.object({ letterId: id }))
      .mutation(({ ctx, input }) => ctx.scope((s) => letterLink(s, input.letterId))),
  }),
  interview: router({
    get: authedProcedure
      .input(caseId)
      .query(({ ctx, input }) => ctx.scope((s) => interviewFor(s, input.caseId))),
    record: authedProcedure.input(answerInput).mutation(async ({ ctx, input }) => {
      await ctx.scope((s) => submitInterview(s, input));
      return ok;
    }),
  }),
  rehire: authedProcedure.input(rehireInput).mutation(async ({ ctx, input }) => {
    await ctx.scope((s) => setRehire(s, input));
    return ok;
  }),
});
