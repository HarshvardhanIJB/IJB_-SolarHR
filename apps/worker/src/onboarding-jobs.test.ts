import { describe, expect, it } from 'vitest';
import { kitSourceNames } from '@solarhr/module-onboarding';
import './onboarding-jobs';

describe('the worker’s start-up', () => {
  it('registers what a joining form reads from the modules above onboarding', () => {
    expect(kitSourceNames()).toEqual(['joining.assets', 'joining.report']);
  });
});
