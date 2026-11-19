import { router } from '../trpc';
import { approvals } from './approvals';
import { audit } from './audit';
import { documents } from './documents';
import { health } from './health';
import { imports } from './imports';
import { me } from './me';
import { notifications } from './notifications';
import { org } from './org';
import { signing } from './signing';
import { templates } from './templates';

export const appRouter = router({
  health,
  me,
  org,
  audit,
  approvals,
  notifications,
  documents,
  templates,
  signing,
  imports,
});

export type AppRouter = typeof appRouter;
