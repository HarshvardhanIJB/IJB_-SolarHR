import type { NotificationChannel } from './events';

/*
 * External channel senders (email, SMS, WhatsApp). No provider is integrated yet: development and
 * tests use the in-memory outbox sender. A provider package later calls
 * `registerChannelSender(createSesEmailSender(...))` (or similar) at worker start.
 */

export type ExternalChannel = Exclude<NotificationChannel, 'in_app'>;

export interface OutgoingMessage {
  deliveryId: string;
  channel: ExternalChannel;
  /** Email address or E.164 phone number. */
  to: string;
  subject: string | null;
  body: string;
}

export interface ChannelSender {
  channel: ExternalChannel;
  /** Sends one message; throws on failure (the delivery is retried). */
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

/**
 * The sender for a channel. Outside production an unregistered channel falls back to the dev
 * outbox; in production it is an error (the delivery fails and is retried, then marked failed).
 */
export function getChannelSender(channel: ExternalChannel, production: boolean): ChannelSender {
  const sender = senders.get(channel);
  if (sender) return sender;
  if (production) throw new Error(`No sender registered for channel ${channel}`);
  return createDevOutboxSender(channel);
}
