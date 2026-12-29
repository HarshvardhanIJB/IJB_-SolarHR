import { closeRemovableFileOwners } from '@solarhr/core/documents';
import { CLEARANCE_GATE, OFFBOARDING_PAYMENT_CHECK } from '@solarhr/module-offboarding';
import {
  FORMER_PAYMENT_CHECK,
  requireFormerPaymentChecks,
  requireSettlementGates,
} from '@solarhr/module-settlements';
import { registerLateCloseItems } from '@solarhr/module-statutory';
import { router } from '../trpc';
import { access } from './access';
import { approvals } from './approvals';
import { assetsRouter } from './assets';
import { attendance } from './attendance';
import { audit } from './audit';
import { careers } from './careers';
import { compensation } from './compensation';
import { demo } from './demo';
import { company } from './company';
import { documents } from './documents';
import { engagementRouter } from './engagement';
import { expenses } from './expenses';
import { pettyCash } from './petty-cash';
import { travel } from './travel';
import { timesheets } from './timesheets';
import { benefits } from './benefits';
import { health } from './health';
import { hiring } from './hiring';
import { hiringAnalytics } from './hiring-analytics';
import { home } from './home';
import { imports } from './imports';
import { interviews } from './interviews';
import { leave } from './leave';
import { backupRouter } from './backup';
import { calendarFeed } from './calendar-feed';
import { calendarSync } from './calendar-sync';
import { incentivesRouter } from './incentives';
import { loansRouter } from './loans';
import { taxDeclarationsRouter } from './tax-declarations';
import { openingPayRouter } from './opening-pay';
import { goLiveRouter } from './go-live';
import { me } from './me';
import { movementsRouter } from './movements';
import { offboardingRouter } from './offboarding';
import { notifications } from './notifications';
import { offers } from './offers';
import { onboarding } from './onboarding';
import { joining } from './joining';
import { joiningKit } from './joining-kit';
import { org } from './org';
import { peopleRouter } from './people';
import { payDocuments } from './pay-documents';
import { payrollOutputs } from './payroll-outputs';
import { payrollRun } from './payroll-run';
import { helpdeskRouter } from './helpdesk';
import { performanceRouter } from './performance';
import { learningRouter } from './learning';
import { periodClose } from './period-close';
import { pipeline } from './pipeline';
import { recordsRouter } from './records';
import { reportsRouter } from './reports';
import { rules } from './rules';
import { settlements } from './settlements';
import { signing } from './signing';
import { statutory } from './statutory';
import { dayCodesRouter, lateArrivalsRouter, musterRouter } from './muster';
import { vaultRouter } from './vault';
import { templates } from './templates';

// Start-up: every gate the settlement screens rely on is in front of them (the routers above
// registered them on import).
requireSettlementGates([CLEARANCE_GATE]);
// And every check in front of a payment after exit (WP-39): settlements' and offboarding's.
requireFormerPaymentChecks([FORMER_PAYMENT_CHECK, OFFBOARDING_PAYMENT_CHECK]);
// A period does not close over an undecided late-arrival deduction.
registerLateCloseItems();
// Every module is loaded: none may claim more files as removable from here on.
closeRemovableFileOwners();

export const appRouter = router({
  health,
  me,
  org,
  company,
  people: peopleRouter,
  audit,
  access,
  approvals,
  notifications,
  calendarFeed,
  calendarSync,
  documents,
  templates,
  signing,
  imports,
  rules,
  hiring,
  hiringAnalytics,
  careers,
  compensation,
  pipeline,
  interviews,
  attendance,
  offers,
  onboarding,
  joining,
  joiningKit,
  leave,
  periodClose,
  payrollRun,
  payrollOutputs,
  payDocuments,
  statutory,
  expenses,
  pettyCash,
  travel,
  backup: backupRouter,
  incentives: incentivesRouter,
  timesheets,
  benefits,
  loans: loansRouter,
  taxDeclarations: taxDeclarationsRouter,
  openingPay: openingPayRouter,
  goLive: goLiveRouter,
  settlements,
  demo,
  home,
  assets: assetsRouter,
  movements: movementsRouter,
  offboarding: offboardingRouter,
  records: recordsRouter,
  helpdesk: helpdeskRouter,
  performance: performanceRouter,
  engagement: engagementRouter,
  learning: learningRouter,
  reports: reportsRouter,
  dayCodes: dayCodesRouter,
  lateArrivals: lateArrivalsRouter,
  muster: musterRouter,
  vault: vaultRouter,
});

export type AppRouter = typeof appRouter;
