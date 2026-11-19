import { router } from '../trpc';
import { approvals } from './approvals';
import { audit } from './audit';
import { health } from './health';
import { me } from './me';
import { notifications } from './notifications';
import { org } from './org';

export const appRouter = router({ health, me, org, audit, approvals, notifications });

export type AppRouter = typeof appRouter;
