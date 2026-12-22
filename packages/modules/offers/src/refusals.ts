/** What the message service said about one message to the candidate (see notify.ts). */
interface Told {
  notice: 'sent' | 'no_template' | 'no_address' | 'refused';
  reason: string | null;
}

/**
 * The messages the service REFUSED when an offer was sent, one trail entry each, with the error's
 * code (never its text) so HR can see why: "the candidate withdrew consent", "no address".
 */
export function refusalEvents(told: {
  email: Told;
  sms: Told;
}): { channel: 'email' | 'sms'; reason: string | null }[] {
  return (['email', 'sms'] as const).flatMap((channel) =>
    told[channel].notice === 'refused' ? [{ channel, reason: told[channel].reason }] : [],
  );
}
