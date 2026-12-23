/*
 * OTP delivery. Production wires an SMS provider implementing OtpSender; development and tests use
 * the in-memory sender. Codes are never logged or returned by anything else.
 */

export interface OtpMessage {
  /** E.164 phone number, e.g. +919000000001. */
  phoneNumber: string;
  code: string;
  purpose: 'verify' | 'password_reset';
}

export interface OtpSender {
  /** True for senders that must never run in production. */
  readonly developmentOnly: boolean;
  /**
   * True when this site has no way to send a text: every request for a phone code is refused in
   * words ("not set up on this site") before a code is made. Staff still sign in with password and
   * authenticator app.
   */
  readonly unavailable?: boolean;
  send(message: OtpMessage): Promise<void>;
}

export interface DevOtpSender extends OtpSender {
  readonly outbox: readonly OtpMessage[];
  /** Latest code sent to `phoneNumber` (tests and local sign-in). */
  latestCode(phoneNumber: string): string | undefined;
  clear(): void;
}

/**
 * Keeps sent codes in memory. With `log: true` (only ever set in development) it also prints them
 * to the server console so a developer can sign in without an SMS provider.
 */
export function createDevOtpSender(options: { log: boolean }): DevOtpSender {
  const outbox: OtpMessage[] = [];
  return {
    developmentOnly: true,
    outbox,
    async send(message) {
      outbox.push(message);
      if (options.log)
        console.info(`[dev-otp] ${message.purpose} ${message.phoneNumber}: ${message.code}`);
    },
    latestCode(phoneNumber) {
      return outbox.findLast((message) => message.phoneNumber === phoneNumber)?.code;
    },
    clear() {
      outbox.length = 0;
    },
  };
}

/**
 * The sender of a production site with no SMS provider: nothing can be sent, and createAuth refuses
 * every phone-code request before one is made (errors.auth.smsNotSetUp). Never pretends to send.
 */
export function createUnavailableOtpSender(): OtpSender {
  return {
    developmentOnly: false,
    unavailable: true,
    async send() {
      throw new Error('Text messages are not set up on this site');
    },
  };
}
