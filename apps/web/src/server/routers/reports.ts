import { z } from 'zod';
import {
  DASHBOARDS,
  dashboardPermission,
  downloadExport,
  listDashboards,
  listMyExports,
  listReports,
  loadDashboard,
  requestExport,
  runReport,
  SCREEN_MAX_ROWS,
} from '@solarhr/module-reports';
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

export const reportsRouter = router({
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
