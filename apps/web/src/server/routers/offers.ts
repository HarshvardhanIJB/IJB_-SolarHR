import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import {
  OfferSubmitError,
  OFFER_STATES,
  acceptInput,
  acceptOffer,
  appointmentInput,
  confirmTypedFigures,
  declineInput,
  declineOffer,
  evaluateDraft,
  getAppointmentLetterLink,
  getLetterLink,
  getMyOffer,
  getMyOfferLetter,
  getOfferById,
  getOfferForApplication,
  getOfferWording,
  getShareLink,
  getWorkspace,
  issueAppointmentLetter,
  listAppointmentLetters,
  listMyOffers,
  listOffers,
  loadDraft,
  offerForSigningRequest,
  loadWording,
  offerStatesFor,
  previewOfferLetter,
  proposalInput,
  readOfferSettings,
  requestOfferRevision,
  requestExtension,
  requeueLetter,
  resetWording,
  revealOffer,
  revisionInput,
  saveProposal,
  saveWording,
  sendOffer,
  settingsInput,
  submitProposal,
  takeBackProposal,
  updateOfferSettings,
  withdrawOffer,
  wordingInput,
} from '@solarhr/module-offers';
import { authedProcedure, router } from '../trpc';

/*
 * Offers (WP-16). Every call goes through the module's services, which apply permission, scope and
 * the rules; this file only checks the shape of the input. Calls that carry or return an amount are
 * mutations: they travel in the body of a POST, never in a URL (a query string ends up in logs).
 * `candidate.*` are the candidate-facing procedures: only the candidate an offer belongs to reaches it.
 */

const id = z.uuid();

const candidateProcedure = authedProcedure.use(({ ctx, next }) => {
  if (ctx.actor.userType !== 'candidate') {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.core.accessDenied' });
  }
  return next();
});

/** The wage-rule refusal travels with its reasons (names and policy words, never an amount). */
function surface<T>(work: Promise<T>): Promise<T> {
  return work.catch((error: unknown) => {
    if (error instanceof OfferSubmitError) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: error.code,
        cause: error,
      });
    }
    throw error;
  });
}

const draft = router({
  /** Opens the builder: the application, the seat, the budget, the choices and the defaults. */
  workspace: authedProcedure
    .input(z.object({ applicationId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getWorkspace(s, input.applicationId))),
  /** The proposal to continue from, with the figures the maker typed (a POST: no amount in a URL). */
  load: authedProcedure
    .input(z.object({ applicationId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => loadDraft(s, input.applicationId))),
  evaluate: authedProcedure
    .input(z.object({ applicationId: id, proposal: proposalInput }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => evaluateDraft(s, input.applicationId, input.proposal)),
    ),
  preview: authedProcedure
    .input(z.object({ applicationId: id, proposal: proposalInput }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => previewOfferLetter(s, input.applicationId, input.proposal)),
    ),
  save: authedProcedure
    .input(z.object({ applicationId: id, proposal: proposalInput }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => saveProposal(s, input.applicationId, input.proposal)),
    ),
  submit: authedProcedure
    .input(z.object({ applicationId: id }))
    .mutation(({ ctx, input }) =>
      surface(ctx.scope((s) => submitProposal(s, input.applicationId))),
    ),
});

const appointment = router({
  issue: authedProcedure
    .input(appointmentInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => issueAppointmentLetter(s, input))),
  list: authedProcedure
    .input(z.object({ offerId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => listAppointmentLetters(s, input.offerId))),
  link: authedProcedure
    .input(z.object({ id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => getAppointmentLetterLink(s, input.id))),
});

// Mutations even to read: the words and the letter can hold amounts.
const wording = router({
  load: authedProcedure
    .input(z.object({ applicationId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => loadWording(s, input.applicationId))),
  save: authedProcedure
    .input(z.object({ applicationId: id, wording: wordingInput }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => saveWording(s, input.applicationId, input.wording)),
    ),
  reset: authedProcedure
    .input(z.object({ applicationId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => resetWording(s, input.applicationId))),
  /** The approver's tick that they read the typed figures. */
  figuresRead: authedProcedure
    .input(z.object({ offerId: id, versionNo: z.number().int().min(1) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => confirmTypedFigures(s, input.offerId, { versionNo: input.versionNo })),
    ),
  /** The letter, its changes from the standard one and the typed figures, for the approver. */
  review: authedProcedure
    .input(z.object({ offerId: id, versionNo: z.number().int().min(1).optional() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => getOfferWording(s, input.offerId, { versionNo: input.versionNo })),
    ),
});

const settings = router({
  get: authedProcedure.query(({ ctx }) => ctx.scope((s) => readOfferSettings(s))),
  update: authedProcedure
    .input(settingsInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => updateOfferSettings(s, input))),
});

const candidate = router({
  list: candidateProcedure.query(({ ctx }) => listMyOffers(ctx.db, ctx.actor)),
  get: candidateProcedure
    .input(z.object({ offerId: id }))
    .query(({ ctx, input }) => getMyOffer(ctx.db, ctx.actor, input.offerId)),
  letter: candidateProcedure
    .input(z.object({ offerId: id }))
    .mutation(({ ctx, input }) => getMyOfferLetter(ctx.db, ctx.actor, input.offerId)),
  /** Where the link of a signing request leads (also one an extension replaced). */
  bySigningRequest: candidateProcedure
    .input(z.object({ requestId: id }))
    .query(({ ctx, input }) => offerForSigningRequest(ctx.db, ctx.actor, input.requestId)),
  accept: candidateProcedure
    .input(acceptInput)
    .mutation(({ ctx, input }) => acceptOffer(ctx.db, ctx.actor, input)),
  decline: candidateProcedure
    .input(declineInput)
    .mutation(({ ctx, input }) => declineOffer(ctx.db, ctx.actor, input)),
  requestRevision: candidateProcedure
    .input(revisionInput)
    .mutation(({ ctx, input }) => requestOfferRevision(ctx.db, ctx.actor, input)),
});

export const offers = router({
  draft,
  wording,
  appointment,
  settings,
  candidate,
  list: authedProcedure
    .input(
      z
        .object({
          states: z.array(z.enum(OFFER_STATES)).max(OFFER_STATES.length).optional(),
          search: z.string().trim().max(120).optional(),
        })
        .default({}),
    )
    .query(({ ctx, input }) => ctx.scope((s) => listOffers(s, input))),
  forApplication: authedProcedure
    .input(z.object({ applicationId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getOfferForApplication(s, input.applicationId))),
  byId: authedProcedure
    .input(z.object({ offerId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getOfferById(s, input.offerId))),
  /** Offer states for cards and records (no amounts; scope applied). */
  states: authedProcedure
    .input(z.object({ applicationIds: z.array(id).max(300) }))
    .query(({ ctx, input }) => ctx.scope((s) => offerStatesFor(s, input.applicationIds))),
  reveal: authedProcedure
    .input(
      z.object({
        offerId: id,
        versionNo: z.number().int().min(1).optional(),
        reason: z.string().trim().min(5).max(200),
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        revealOffer(s, input.offerId, { versionNo: input.versionNo, reason: input.reason }),
      ),
    ),
  takeBack: authedProcedure
    .input(z.object({ offerId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => takeBackProposal(s, input.offerId))),
  send: authedProcedure
    .input(z.object({ offerId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => sendOffer(s, input.offerId))),
  shareLink: authedProcedure
    .input(z.object({ offerId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => getShareLink(s, input.offerId))),
  letterLink: authedProcedure
    .input(z.object({ offerId: id, versionNo: z.number().int().min(1).optional() }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => getLetterLink(s, input.offerId, { versionNo: input.versionNo })),
    ),
  requeueLetter: authedProcedure
    .input(z.object({ offerId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => requeueLetter(s, input.offerId))),
  extend: authedProcedure
    .input(z.object({ offerId: id, validUntil: z.string(), reason: z.string().trim().max(300) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        requestExtension(s, input.offerId, {
          validUntil: input.validUntil,
          reason: input.reason,
        }),
      ),
    ),
  withdraw: authedProcedure
    .input(z.object({ offerId: id, reason: z.string().trim().min(10).max(300) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => withdrawOffer(s, input.offerId, { reason: input.reason })),
    ),
});
