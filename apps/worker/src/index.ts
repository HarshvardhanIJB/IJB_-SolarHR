export const packageName = '@solarhr/worker' as const;
export {
  DELIVER_QUEUE,
  DeliveryRetry,
  handleHealthJob,
  HEALTH_QUEUE,
  OUTBOX_QUEUE,
  registerJobs,
  SLA_SWEEP_QUEUE,
  type JobDeps,
} from './jobs';
