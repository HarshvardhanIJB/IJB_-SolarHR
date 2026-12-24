import { createContext } from '../../../../../server/context';
import { respondWithExport } from '../../../../../server/hiring-export-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request: Request): Promise<Response> {
  return respondWithExport(createContext({ req: request }), request.url);
}
