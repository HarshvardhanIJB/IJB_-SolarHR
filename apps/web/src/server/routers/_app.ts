import { router } from '../trpc';
import { audit } from './audit';
import { health } from './health';
import { me } from './me';
import { org } from './org';

export const appRouter = router({ health, me, org, audit });

export type AppRouter = typeof appRouter;
