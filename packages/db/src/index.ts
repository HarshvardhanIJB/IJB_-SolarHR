export const packageName = '@solarhr/db' as const;
export { createDb } from './client';
export { isConnectionError, retryConnect } from './connection-retry';
export type { ConnectRetryOptions } from './connection-retry';
export type { Database, DbClient, DbClientOptions, Executor, Transaction } from './client';
// Migration code is not exported here (it reads files next to the package and must stay out of
// app bundles): scripts and test helpers import '@solarhr/db/migrate'.
export * as schema from './schema/index';
export * from './schema/index';
