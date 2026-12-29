import { describe, expect, it } from 'vitest';
import { holdsMore } from './closed-months';

type Month = Parameters<typeof holdsMore>[0];
const month = (rejected: boolean) =>
  ({
    overtimeMinutes: 0,
    holidayWork: [],
    overtimeStatutory: { minutes: 120, rejected },
  }) as unknown as Month;

describe('a month closed again', () => {
  it('holds more where a rejection was taken back, with the same hours recorded', () => {
    expect(holdsMore(month(false), month(true))).toBe(true);
    expect(holdsMore(month(false), month(false))).toBe(false);
    expect(holdsMore(month(true), month(false))).toBe(false);
  });
});
