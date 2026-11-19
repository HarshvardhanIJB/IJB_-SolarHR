export const packageName = '@solarhr/db' as const;
export { createDb } from './client';
export type { Database, DbClient, DbClientOptions, Executor, Transaction } from './client';
export { migrateDatabase, migrationsFolder } from './migrate';
export * as schema from './schema/index';
export * from './schema/index';
