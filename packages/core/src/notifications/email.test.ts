import { describe, expect, it } from 'vitest';
import { DeliveryError, type OutgoingMessage } from './channels';
import {
  buildMail,
  classifySmtpError,
  createEmailSender,
  isSingleMailbox,
  type EmailConfig,
  type MailMessage,
} from './email';

const config: EmailConfig = {
  host: 'mail.example.test',
  port: 587,
  user: 'mailer@example.com',
  password: 'invented-password-9f3',
  from: 'hr@example.com',
};

const message = (over: Partial<OutgoingMessage> = {}): OutgoingMessage => ({
  deliveryId: 'd1',
  channel: 'email',
  to: 'asha@example.com',
  subject: 'Leave approved',
  body: 'Your leave was approved.',
  ...over,
});

const thrown = (work: () => unknown): DeliveryError => {
  try {
    work();
  } catch (error) {
    return error as DeliveryError;
  }
  throw new Error('nothing was thrown');
};

describe('e-mail composition', () => {
  it('keeps a line break in a name or subject from adding a header or a recipient', () => {
    const attack =
      'Asha\r\nBcc: other@example.com\nX-Injected: 1\rTo: third@example.com\u2028Cc: a@example.com';
    const mail = buildMail(config.from, message({ subject: attack }));
    expect(mail.subject).not.toMatch(/[\r\n\u2028\u2029]/);
    expect(mail.subject.startsWith('Asha Bcc: other@example.com')).toBe(true);
    expect(mail.to).toBe('asha@example.com');
    expect(Object.keys(mail).sort()).toEqual([
      'attachments',
      'from',
      'messageId',
      'subject',
      'text',
      'to',
    ]);
    // The same for every try of a delivery.
    expect(mail.messageId).toBe('<d1@example.com>');
  });

  it.each([
    'asha@example.com\r\nBcc: other@example.com',
    'asha@example.com,other@example.com',
    'asha@example.com; other@example.com',
    'Asha <asha@example.com>',
    'asha@example.com other@example.com',
    'asha@example.com\u0000',
    'not-an-address',
    '',
  ])('refuses %j as a recipient, for good', (to) => {
    expect(isSingleMailbox(to)).toBe(false);
    const error = thrown(() => buildMail(config.from, message({ to })));
    expect(error).toBeInstanceOf(DeliveryError);
    expect(error.kind).toBe('message');
    // The reason never repeats the address.
    expect(error.reason).not.toContain('@');
  });

  it('keeps a file name from breaking out of its header', () => {
    const mail = buildMail(
      config.from,
      message({
        calendar: { filename: 'a"\r\nContent-Type: x/y.ics', content: 'BEGIN:VCALENDAR' },
      }),
    );
    expect(mail.attachments[0]!.filename).not.toMatch(/["\r\n]/);
    expect(mail.attachments[0]!.contentType).toBe('text/calendar; charset=utf-8; method=PUBLISH');
  });
});

describe('calendar attachment', () => {
  it.each(['REQUEST', 'CANCEL'])('announces the file’s own method, %s', (method) => {
    const content = `BEGIN:VCALENDAR\r\nMETHOD:${method}\r\nEND:VCALENDAR\r\n`;
    const mail = buildMail(config.from, message({ calendar: { filename: 'a.ics', content } }));
    expect(mail.attachments[0]!.contentType).toContain(`method=${method}`);
  });
});

describe('SMTP failures', () => {
  it.each([
    [{ responseCode: 550, command: 'RCPT TO' }, 'message'],
    [{ responseCode: 554, command: 'DATA' }, 'message'],
    [{ code: 'EENVELOPE' }, 'message'],
    [{ responseCode: 553, command: 'MAIL FROM' }, 'channel'],
    [{ responseCode: 502, command: 'EHLO' }, 'channel'],
    [{ responseCode: 535, code: 'EAUTH' }, 'channel'],
    [{ code: 'ETLS' }, 'channel'],
    [{ responseCode: 451, command: 'RCPT TO' }, 'temporary'],
    [{ responseCode: 421 }, 'temporary'],
    [{ code: 'ETIMEDOUT', command: 'CONN' }, 'temporary'],
    [{ code: 'ETIMEDOUT', command: 'DATA' }, 'timeout'],
  ])('sorts %j as %s', (failure, kind) => {
    expect(classifySmtpError(failure).kind).toBe(kind);
  });

  it('never carries the server’s words, the password or an address into the reason', async () => {
    const sender = createEmailSender(config, {
      send: async () => {
        throw Object.assign(
          new Error(`535 bad login ${config.user} ${config.password} asha@example.com`),
          { responseCode: 535, code: 'EAUTH' },
        );
      },
    });
    const error = (await sender.send(message()).catch((e: unknown) => e)) as DeliveryError;
    for (const secret of [config.password, config.user, 'asha@example.com', 'bad login']) {
      expect(error.message).not.toContain(secret);
      expect(error.reason).not.toContain(secret);
    }
  });

  it('reports a message as sent only when the transport accepted it', async () => {
    const handed: MailMessage[] = [];
    const sender = createEmailSender(config, {
      send: async (mail) => {
        handed.push(mail);
        return { messageId: '<abc@mail.example.test>' };
      },
    });
    await expect(sender.send(message())).resolves.toEqual({
      providerMessageId: '<abc@mail.example.test>',
    });
    expect(handed).toEqual([
      expect.objectContaining({ from: config.from, to: 'asha@example.com' }),
    ]);
  });
});
