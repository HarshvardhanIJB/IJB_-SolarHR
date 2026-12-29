import type { NotificationChannel } from './events';

/*
 * External channel senders (email, SMS, WhatsApp). Which provider is used is set by environment
 * variables (see config.ts and docs/DEPLOY.md); no vendor is built in. Development and tests use
 * the in-memory outbox sender.
 */

export type ExternalChannel = Exclude<NotificationChannel, 'in_app'>;

export interface OutgoingMessage {
  deliveryId: string;
  channel: ExternalChannel;
  /** Email address or E.164 phone number. */
  to: string;
  subject: string | null;
  body: string;
  /** SMS and WhatsApp: the registered template and the values that fill it, in its order. */
  template?: { id: string; values: string[] };
  /** E-mail: a calendar file to attach. */
  calendar?: { filename: string; content: string };
}

/**
 * What a failure means, which decides what happens to the delivery:
 *  - `message`: this recipient or this content was refused. Failed, not retried.
 *  - `channel`: our setup is wrong (key, address, sender). Nothing went out: the channel is paused
 *    and its messages wait until a test message gets through.
 *  - `temporary`: nothing went out and it may work later. Retried.
 *  - `timeout`: the server may have taken it. Tried once more, then left as not confirmed.
 *  - `unrecognised`: the server answered in a way that does not say it accepted. Not confirmed,
 *    and the channel is paused.
 */
export type FailureKind = 'message' | 'channel' | 'temporary' | 'timeout' | 'unrecognised';

/**
 * Why a sender did not send. `reason` is stored on the delivery and read by an administrator, so it
 * is a fixed sentence of ours with at most a status or error code: never a server's reply text,
 * which can echo an address or a key.
 */
export class DeliveryError extends Error {
  /** The server may have taken the message although it reports a failure. */
  readonly maybeSent: boolean;
  /** The reply's field names, never its values: shown after a failed test so a setting can be written. */
  readonly shape: string | undefined;

  constructor(
    readonly reason: string,
    readonly kind: FailureKind,
    options: { maybeSent?: boolean; shape?: string } = {},
  ) {
    super(reason);
    this.name = 'DeliveryError';
    this.maybeSent = options.maybeSent ?? false;
    this.shape = options.shape;
  }
}

export interface ChannelSender {
  channel: ExternalChannel;
  /** A sender that cannot send without a registered template (a real SMS or WhatsApp gateway). */
  needsTemplate?: boolean;
  /**
   * Sends one message and resolves only when the server accepted it; throws otherwise. A
   * `DeliveryError` says whether to retry; anything else is retried.
   */
  send(message: OutgoingMessage): Promise<{ providerMessageId: string }>;
}

/** Messages "sent" by development senders, newest last. In memory only; never logged. */
export const devOutbox: OutgoingMessage[] = [];

export function createDevOutboxSender(channel: ExternalChannel): ChannelSender {
  return {
    channel,
    async send(message) {
      devOutbox.push(message);
      return { providerMessageId: `dev-${channel}-${devOutbox.length}` };
    },
  };
}

const senders = new Map<ExternalChannel, ChannelSender>();

export function registerChannelSender(sender: ChannelSender): void {
  senders.set(sender.channel, sender);
}

/** The registered (real) sender of a channel, if one is set up; never the development fallback. */
export function registeredChannelSender(channel: ExternalChannel): ChannelSender | undefined {
  return senders.get(channel);
}

export function resetChannelSenders(): void {
  senders.clear();
}
