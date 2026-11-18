import { getDb } from './db';
import type { Context } from './trpc';

export function createContext(): Context {
  return { pingDb: () => getDb().ping() };
}
