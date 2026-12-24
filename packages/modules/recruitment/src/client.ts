/*
 * The pure parts of the recruitment module that browser code may import: no database, no Node.
 * (The module's main entry pulls in the server.)
 */
export {
  applicationAnswersSchema,
  maskEmail,
  maskPhone,
  normalizePhone,
  RESUME_DOCUMENT_TYPE,
  RESUME_MAX_BYTES,
  RESUME_MEDIA_TYPES,
  RESUME_OWNER_TYPE,
  type ApplicationAnswers,
} from './applications/validate';
export { APPLICATION_CONSENT, STAFF_CONSENT_METHODS } from './applications/consent';
export { slugify } from './util-pure';
export * from './pipeline/state';
export * from './messages/merge-fields';
export { duplicateSuggestion, nameSimilarity, normalizeName } from './candidates/matching';
export * from './interviews/time';
export * from './interviews/state';
export * from './interviews/conflicts';
export * from './scorecards/consolidate';
export * from './scorecards/visibility';
export * from './screening/knockout';
export * from './analytics/pure/report';
export { COST_KINDS, type CostKind } from './analytics/pure/cost';
export { FUNNEL, type FunnelKind } from './analytics/pure/conversion';
export { median } from './analytics/pure/model';
export { OFFER_OUTCOMES } from './analytics/pure/offers';
