import { describe, expect, it } from 'vitest';
import { closeItemSourceKeys } from '@solarhr/module-period-close';
import { LATE_CLOSE_ITEMS } from '@solarhr/module-statutory';
import './_app';

describe('web start-up', () => {
  it('holds a period close while late-arrival deductions are open', () => {
    expect(closeItemSourceKeys()).toContain(LATE_CLOSE_ITEMS);
  });
});
