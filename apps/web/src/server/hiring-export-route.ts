import { PassThrough, Readable } from 'node:stream';
import { TRPCError } from '@trpc/server';
import { prepareHiringExport } from '@solarhr/module-recruitment';
import { analyticsFilter, analyticsPick } from './routers/hiring-analytics';
import { createCallerFactory, permissionProcedure, router, type Context } from './trpc';

/*
 * GET /api/hiring/analytics/export: the whole list behind a figure as a workbook, streamed. A route
 * rather than a call, so the file is not held twice or sent as text inside an answer. It goes
 * through a one-procedure router, so sign-in, second factor, permission and scope are the same as
 * for every other read; the export is audited.
 */

const exporter = router({
  file: permissionProcedure('recruitment.analytics.read')
    .input(analyticsFilter.extend({ pick: analyticsPick }))
    .query(({ ctx, input }) => {
      const { pick, ...filter } = input;
      return ctx.scope((s) => prepareHiringExport(s, filter, pick));
    }),
});
const createCaller = createCallerFactory(exporter);

const STATUS: Partial<Record<TRPCError['code'], number>> = {
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
};

/** The route's work on a request context (exported for its tests). */
export async function respondWithExport(ctx: Context, url: string): Promise<Response> {
  const input = Object.fromEntries(new URL(url).searchParams) as Parameters<
    ReturnType<typeof createCaller>['file']
  >[0];
  try {
    const file = await createCaller(ctx).file(input);
    const sink = new PassThrough();
    void file.write(sink).catch((error: unknown) => sink.destroy(error as Error));
    return new Response(Readable.toWeb(sink) as unknown as ReadableStream<Uint8Array>, {
      headers: {
        'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'content-disposition': `attachment; filename="${file.fileName}"`,
        'cache-control': 'private, no-store',
      },
    });
  } catch (error) {
    if (error instanceof TRPCError) {
      return new Response(null, { status: STATUS[error.code] ?? 400 });
    }
    throw error;
  }
}
