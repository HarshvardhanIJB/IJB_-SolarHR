import { describe, expect, it } from 'vitest';
import { refusalEvents } from './refusals';

const sent = { notice: 'sent', reason: null } as const;
const refused = (reason: string) => ({ notice: 'refused', reason }) as const;

describe('refusalEvents', () => {
  it('has nothing to say when both messages went', () => {
    expect(refusalEvents({ email: sent, sms: sent })).toEqual([]);
  });
  it('names each refused message with its reason', () => {
    expect(
      refusalEvents({
        email: refused('errors.pipeline.message.consentWithdrawn'),
        sms: refused('errors.pipeline.message.tooLong'),
      }),
    ).toEqual([
      { channel: 'email', reason: 'errors.pipeline.message.consentWithdrawn' },
      { channel: 'sms', reason: 'errors.pipeline.message.tooLong' },
    ]);
  });
  it('does not count a message that was never tried', () => {
    expect(
      refusalEvents({
        email: refused('errors.pipeline.message.noAddress'),
        sms: { notice: 'no_template', reason: null },
      }),
    ).toEqual([{ channel: 'email', reason: 'errors.pipeline.message.noAddress' }]);
  });
});
