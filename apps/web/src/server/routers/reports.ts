import { z } from 'zod';
import {
  BUILT_FORMATS,
  createBoard,
  createSaved,
  createSchedule,
  DASHBOARDS,
  dashboardPermission,
  downloadDelivery,
  duplicateSaved,
  exportBuilt,
  getBoard,
  getSaved,
  listBoards,
  listDatasets,
  listDeliveries,
  listSaved,
  listSchedules,
  removeBoard,
  removeSaved,
  removeSchedule,
  runDataset,
  runSaved,
  scheduleSchema,
  setScheduleStatus,
  shareBoard,
  sharesSchema,
  shareSaved,
  sharingChoices,
  tileData,
  tileSchema,
  updateBoard,
  updateSaved,
  updateSchedule,
  downloadExport,
  listDashboards,
  listMyExports,
  listReports,
  loadDashboard,
  requestExport,
  runReport,
  SCREEN_MAX_ROWS,
} from '@solarhr/module-reports';
import { queryDefSchema } from '@solarhr/module-reports/pure';
import '../report-catalogue';
import { anyPermissionProcedure, permissionProcedure, router } from '../trpc';

/*
 * Reports and dashboards (WP-60). Every procedure goes through the reports module's services, which
 * apply each report's own permission and the viewer's scope; this file validates the input.
 */

const reportId = z.string().max(80);
const filters = z.record(z.string().max(32), z.string().max(64)).default({});

const read = permissionProcedure('reports.report.read');
const take = permissionProcedure('reports.report.export');
const dashboards = anyPermissionProcedure(...DASHBOARDS.map(dashboardPermission));
const save = permissionProcedure('reports.saved.manage');
const share = permissionProcedure('reports.saved.share');
const schedule = permissionProcedure('reports.schedule.manage');

const id = z.object({ id: z.uuid() });
const name = z.string().trim().min(1).max(120);
const datasetId = z.string().max(40);
const source = z.union([
  z.object({ reportId: z.uuid() }),
  z.object({ datasetId, query: queryDefSchema }),
]);
const tiles = z.array(tileSchema).max(12);

/* The report builder (WP-61a): every read and run goes through the module's services, which apply
 * the viewer's permissions, scope and hidden columns. */
const builderRouter = router({
  datasets: read.query(({ ctx }) => ctx.scope(async (s) => listDatasets(s))),
  // A mutation: a long definition does not fit an address, and each look is a new run.
  preview: read
    .input(
      z.object({
        datasetId,
        query: queryDefSchema,
        choicesFor: z.array(z.string().max(60)).max(15).optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => runDataset(s, input))),
  export: take
    .input(z.object({ source, format: z.enum(BUILT_FORMATS) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => exportBuilt(s, input.source, input.format))),
});

const savedRouter = router({
  list: read.query(({ ctx }) => ctx.scope((s) => listSaved(s))),
  get: read.input(id).query(({ ctx, input }) => ctx.scope((s) => getSaved(s, input.id))),
  run: read.input(id).query(({ ctx, input }) => ctx.scope((s) => runSaved(s, input))),
  create: save
    .input(z.object({ name, datasetId, query: queryDefSchema }))
    .mutation(({ ctx, input }) => ctx.scope((s) => createSaved(s, input))),
  update: save
    .input(
      z.object({
        id: z.uuid(),
        name,
        query: queryDefSchema,
        // What the owner was shown would be left out, and agreed to.
        confirmRemoved: z.array(z.string().max(200)).max(60).optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => updateSaved(s, input))),
  remove: save.input(id).mutation(({ ctx, input }) => ctx.scope((s) => removeSaved(s, input.id))),
  duplicate: save
    .input(z.object({ id: z.uuid(), name }))
    .mutation(({ ctx, input }) => ctx.scope((s) => duplicateSaved(s, input))),
  choices: share.query(({ ctx }) => ctx.scope((s) => sharingChoices(s))),
  share: share
    .input(sharesSchema.extend({ id: z.uuid() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => shareSaved(s, input))),
});

const schedulesRouter = router({
  list: schedule
    .input(z.object({ reportId: z.uuid().optional() }))
    .query(({ ctx, input }) => ctx.scope((s) => listSchedules(s, input))),
  create: schedule
    .input(z.object({ reportId: z.uuid(), rule: scheduleSchema }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => createSchedule(s, { ...input.rule, reportId: input.reportId })),
    ),
  update: schedule
    .input(z.object({ id: z.uuid(), rule: scheduleSchema }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => updateSchedule(s, { ...input.rule, id: input.id })),
    ),
  setStatus: schedule
    .input(z.object({ id: z.uuid(), status: z.enum(['active', 'paused']) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => setScheduleStatus(s, input))),
  remove: schedule
    .input(id)
    .mutation(({ ctx, input }) => ctx.scope((s) => removeSchedule(s, input.id))),
  deliveries: schedule
    .input(z.object({ reportId: z.uuid().optional() }))
    .query(({ ctx, input }) => ctx.scope((s) => listDeliveries(s, input))),
  download: take
    .input(id)
    .mutation(({ ctx, input }) => ctx.scope((s) => downloadDelivery(s, input))),
});

const boardsRouter = router({
  list: read.query(({ ctx }) => ctx.scope((s) => listBoards(s))),
  get: read.input(id).query(({ ctx, input }) => ctx.scope((s) => getBoard(s, input.id))),
  tile: read
    .input(z.object({ boardId: z.uuid(), key: z.string().max(40) }))
    .query(({ ctx, input }) => ctx.scope((s) => tileData(s, input))),
  create: save
    .input(z.object({ name, tiles }))
    .mutation(({ ctx, input }) => ctx.scope((s) => createBoard(s, input))),
  update: save
    .input(z.object({ id: z.uuid(), name, tiles }))
    .mutation(({ ctx, input }) => ctx.scope((s) => updateBoard(s, input))),
  remove: save.input(id).mutation(({ ctx, input }) => ctx.scope((s) => removeBoard(s, input.id))),
  share: share
    .input(sharesSchema.extend({ id: z.uuid() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => shareBoard(s, input))),
});

export const reportsRouter = router({
  builder: builderRouter,
  saved: savedRouter,
  schedules: schedulesRouter,
  boards: boardsRouter,
  list: read.query(({ ctx }) => ctx.scope(async (s) => listReports(s))),
  run: read.input(z.object({ id: reportId, filters })).query(({ ctx, input }) =>
    ctx.scope(async (s) => {
      const result = await runReport(s, input);
      return {
        ...result,
        rows: result.rows.slice(0, SCREEN_MAX_ROWS),
        total: result.rows.length,
      };
    }),
  ),
  export: take
    .input(z.object({ id: reportId, filters, format: z.enum(['xlsx', 'pdf']) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => requestExport(s, input))),
  exports: take.query(({ ctx }) => ctx.scope((s) => listMyExports(s))),
  download: take
    .input(z.object({ id: z.uuid() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => downloadExport(s, input))),
  dashboards: dashboards.query(({ ctx }) => ctx.scope(async (s) => listDashboards(s))),
  dashboard: dashboards
    .input(z.object({ key: z.enum(DASHBOARDS) }))
    .query(({ ctx, input }) => ctx.scope((s) => loadDashboard(s, input))),
});
