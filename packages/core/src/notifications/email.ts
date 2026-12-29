import { DeliveryError, type ChannelSender, type OutgoingMessage } from './channels';

/*
 * E-mail by SMTP submission. This file builds what goes on the wire and reads the server's answer;
 * the socket work is a `MailTransport`, given in from outside.
 *
 * No text a person typed reaches a header as it is: the subject and the file name lose every
 * control character (so a line break cannot start a header), and the recipient must be exactly one
 * address, the one on the delivery row.
 */

export interface EmailConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  from: string;
}

export interface MailMessage {
  /** The same for every try of one delivery, so that a mail system can drop a repeat. */
  messageId: string;
  from: string;
  to: string;
  subject: string;
  text: string;
  attachments: { filename: string; contentType: string; content: string }[];
}

export interface MailTransport {
  /** Resolves only when the server accepted the message for the recipient. */
  send(message: MailMessage): Promise<{ messageId: string }>;
}

/** One line of header text: control characters and line separators become a space. */
export function toHeaderText(value: string, max = 300): string {
  return value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    .trim()
    .slice(0, max);
}

// One mailbox: no space, control character, list separator, angle bracket or quote.
const MAILBOX = /^[^\s\p{C}@<>(),;:"\\[\]]+@[^\s\p{C}@<>(),;:"\\[\]]+$/u;

export function isSingleMailbox(value: string): boolean {
  return value.length <= 254 && MAILBOX.test(value);
}

export function buildMail(from: string, message: OutgoingMessage): MailMessage {
  if (!isSingleMailbox(message.to)) {
    throw new DeliveryError('The recipient’s e-mail address is not a valid address.', 'message');
  }
  const domain = from.slice(from.lastIndexOf('@') + 1);
  return {
    messageId: `<${message.deliveryId.replace(/[^A-Za-z0-9-]/g, '')}@${domain}>`,
    from,
    to: message.to,
    subject: toHeaderText(message.subject ?? ''),
    // The body is data, not a header; line ends are made uniform for the wire.
    text: message.body.replace(/\r\n?/g, '\n'),
    attachments: message.calendar
      ? [
          {
            filename: toHeaderText(message.calendar.filename, 100).replace(/["\\/]/g, '_'),
            // An invitation says REQUEST or CANCEL; the header must say the same as the file.
            contentType: `text/calendar; charset=utf-8; method=${
              /^METHOD:([A-Z]+)\r?$/m.exec(message.calendar.content)?.[1] ?? 'PUBLISH'
            }`,
            content: message.calendar.content,
          },
        ]
      : [],
  };
}

/** What an SMTP client library reports about a failed send. */
interface SmtpFailure {
  responseCode?: number;
  code?: string;
  command?: string;
}

/** Turns a failed send into a sentence for the administrator and what to do about it. */
export function classifySmtpError(error: unknown): DeliveryError {
  if (error instanceof DeliveryError) return error;
  const { responseCode, code, command } = (error ?? {}) as SmtpFailure;
  const at = typeof responseCode === 'number' ? ` (${responseCode})` : '';
  if (code === 'EAUTH' || [530, 534, 535, 538].includes(responseCode ?? 0)) {
    return new DeliveryError(`The mail server did not accept the sign-in${at}.`, 'channel');
  }
  if (typeof responseCode === 'number' && responseCode >= 500) {
    if (command?.startsWith('MAIL')) {
      return new DeliveryError(`The mail server rejected the sender address${at}.`, 'channel');
    }
    if (command?.startsWith('RCPT')) {
      return new DeliveryError(`The mail server refused the recipient’s address${at}.`, 'message');
    }
    if (command?.startsWith('DATA')) {
      return new DeliveryError(`The mail server rejected the message${at}.`, 'message');
    }
    return new DeliveryError(`The mail server refused the connection’s setup${at}.`, 'channel');
  }
  if (typeof responseCode === 'number') {
    return new DeliveryError(`The mail server asked to try again later${at}.`, 'temporary');
  }
  if (code === 'EENVELOPE') {
    return new DeliveryError('The mail server could not take the recipient’s address.', 'message');
  }
  if (code === 'ETLS' || code?.includes('CERT')) {
    return new DeliveryError(
      'The connection to the mail server could not be secured (check its certificate).',
      'channel',
    );
  }
  // Silence after the message was handed over: the server may have it.
  if (command?.startsWith('DATA')) {
    return new DeliveryError('Not confirmed: the mail server did not answer in time.', 'timeout');
  }
  return new DeliveryError('The mail server could not be reached.', 'temporary');
}

export function createEmailSender(config: EmailConfig, transport: MailTransport): ChannelSender {
  return {
    channel: 'email',
    async send(message) {
      const mail = buildMail(config.from, message);
      try {
        const { messageId } = await transport.send(mail);
        return { providerMessageId: toHeaderText(messageId, 200) };
      } catch (error) {
        throw classifySmtpError(error);
      }
    },
  };
}
