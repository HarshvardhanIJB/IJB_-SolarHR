import { registerOpeningPayModule } from './register';

export * from './client';
export * from './constants';
export * from './permissions';
export { registerOpeningPayModule } from './register';
export {
  discardBatch,
  recordNoEarlierPay,
  submitBatch,
  templateWorkbook,
  uploadFigures,
  type BatchRow,
  type UploadResult,
} from './imports';
export {
  overview,
  personRecord,
  reviewBatch,
  saveTolerance,
  toleranceOf,
  type BatchReview,
  type BatchView,
  type MonthFigures,
  type Overview,
  type PersonRecord,
  type PersonRow,
  type QuarterTotal,
  type ReviewPerson,
  type VersionView,
} from './reads';
export { openingPayProgress, type OpeningProgress } from './status';
export { openingPaySource } from './source';
export { openingPaySpec } from './spec';
export { openingWorkbook, templateRow, type MonthOfPay, type TemplateRow } from './workbook';
export { salaryOnRecord } from './salary';
export { saveReturnFigures } from './returns';
export { openingTaxYear } from './status';

registerOpeningPayModule();
