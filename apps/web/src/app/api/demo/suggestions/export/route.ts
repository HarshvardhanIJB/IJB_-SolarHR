import { TRPCError } from '@trpc/server';
import { exportSuggestionsCsv } from '@solarhr/module-demo';
import { createContext } from '../../../../../server/context';
import { createCallerFactory, permissionProcedure, router } from '../../../../../server/trpc';

export const dynamic = 'force-dynamic';

// A one-procedure router so the export goes through the same permission, scope and audit path as
// everything else (the demo switch is checked by the service).
const exporter = router({
  csv: permissionProcedure('demo.suggestion.read').query(({ ctx }) =>
    ctx.scope((s) => exportSuggestionsCsv(s)),
  ),
});
const createCaller = createCallerFactory(exporter);

/** GET /api/demo/suggestions/export: every suggestion as CSV (admins only; 404 unless demo mode). */
export async function GET(request: Request): Promise<Response> {
  const caller = createCaller(createContext({ req: request }));
  try {
    const csv = await caller.csv();
    return new Response(csv, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="demo-suggestions.csv"',
        'cache-control': 'no-store',
      },
    });
  } catch (error) {
    if (error instanceof TRPCError) {
      const status =
        error.code === 'UNAUTHORIZED'
          ? 401
          : error.code === 'FORBIDDEN'
            ? 403
            : error.code === 'NOT_FOUND'
              ? 404
              : 400;
      return new Response(null, { status });
    }
    throw error;
  }
}
