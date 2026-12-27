import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { createContext } from '../../../../server/context';
import { cacheMeta } from '../../../../server/no-store';
import { appRouter } from '../../../../server/routers/_app';

const handler = (request: Request) =>
  fetchRequestHandler({
    endpoint: '/api/trpc',
    req: request,
    router: appRouter,
    createContext: ({ req }) => createContext({ req }),
    responseMeta: ({ paths }) => cacheMeta(paths),
  });

export { handler as GET, handler as POST };
