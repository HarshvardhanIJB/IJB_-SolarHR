import { describe, expect, it } from 'vitest';
import { APPROVAL_KINDS } from './kinds';

describe('company set-up in the inbox', () => {
  it('opens the change by its own id, so a location, a limit or a document type is not lost on the entities screen', () => {
    const kind = APPROVAL_KINDS['core.company_change'];
    expect(kind?.module).toBe('company');
    expect(kind?.screen('6f1d2c3a-0000-4000-8000-000000000001')).toBe(
      '/staff/settings/company/changes/6f1d2c3a-0000-4000-8000-000000000001',
    );
  });
});
