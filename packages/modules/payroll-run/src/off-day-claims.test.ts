import { describe, expect, it } from 'vitest';
import { timeFactsOf, type RunEnv } from './gather';

/*
 * What the run nets against statutory overtime: the holiday-work claims of days off, public holidays
 * as much as weekly offs, so that neither is paid twice.
 */

describe('days off paid as holiday work', () => {
  it('counts public holidays with weekly offs', async () => {
    const env = {
      attendance: {
        aligned: true,
        payPeriodFromOf: async () => null,
        payable: {
          people: [
            {
              personId: 'p1',
              milli: {
                lop: 0,
                workingDaysInPeriod: 25_000,
                workingDaysEmployed: 25_000,
              },
              lateLop: [],
              earlierReversals: [],
              overtimeMinutes: 0,
              overtimeStatutory: null,
              holidayWorkExtraPay: [{ dayKind: 'weekly_off' }, { dayKind: 'holiday' }],
            },
          ],
        },
      },
    } as unknown as RunEnv;
    const facts = await timeFactsOf(undefined as never, env, { personId: 'p1', exitDate: null });
    expect(facts).toMatchObject({ holidayClaims: 2, offDayClaims: 2 });
  });
});
