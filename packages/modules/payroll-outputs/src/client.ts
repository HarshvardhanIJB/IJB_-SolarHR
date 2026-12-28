/** Browser-safe exports of the payroll outputs module: constants and pure rules, no database. */
export * from './constants';
export {
  amountInWords,
  inr,
  plainRupees,
  monthLabel,
  dayLabel,
  registerState,
  PAYSLIP_LAYOUT_VERSION,
  DETAIL_FIELDS,
  FRAME_FIELDS,
  DATE_FORMATS,
  PAYMENT_STATUSES,
  BANK_FORMATS,
  type PaymentStatus,
  type RegisterState,
} from './pure';
