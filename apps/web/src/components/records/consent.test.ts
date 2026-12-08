import { AADHAAR_CONSENT_TEXT } from '@solarhr/module-people';
import { describe, expect, it } from 'vitest';
import records from '../../../messages/en/records.json';

describe('the Aadhaar consent', () => {
  it('shows the person the words the server records', () => {
    expect(records.mine.consent).toBe(AADHAAR_CONSENT_TEXT);
  });
});
