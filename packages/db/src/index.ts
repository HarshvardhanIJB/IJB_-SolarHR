export const packageName = '@solarhr/db' as const;
export { createDb } from './client';
export type { DbClient, DbClientOptions } from './client';
export * as schema from './schema/index';
