import type { Env } from '../env';
import { createGraphCalendarWriter, type GraphConfig, type GraphOptions } from './graph';
import { createStandInCalendarWriter, type CalendarWriter } from './writer';

/* Which writer this deployment has, decided by environment variables alone. */

export type CalendarSetup =
  /** Entries are written to Microsoft 365. */
  | 'ready'
  /** A real site with no Microsoft app: nothing is written, entries wait. */
  | 'not_set_up'
  /** A demo site: nothing leaves it. */
  | 'demo'
  /** Development and tests without a Microsoft app: a stand-in records and sends nothing. */
  | 'stand_in';

export function graphConfigFrom(env: Env): GraphConfig | null {
  const {
    MICROSOFT_TENANT_ID: tenantId,
    MICROSOFT_CLIENT_ID: clientId,
    MICROSOFT_CLIENT_SECRET: clientSecret,
  } = env;
  return tenantId && clientId && clientSecret ? { tenantId, clientId, clientSecret } : null;
}

export function calendarSetup(env: Env): CalendarSetup {
  if (env.DEMO_MODE) return 'demo';
  if (graphConfigFrom(env)) return 'ready';
  return env.NODE_ENV === 'production' ? 'not_set_up' : 'stand_in';
}

/** The writer, or null on a real site that is not set up. A demo never reaches Microsoft. */
export function calendarWriterFrom(env: Env, options: GraphOptions = {}): CalendarWriter | null {
  const setup = calendarSetup(env);
  if (setup === 'not_set_up') return null;
  if (setup === 'ready') return createGraphCalendarWriter(graphConfigFrom(env)!, options);
  return createStandInCalendarWriter();
}
