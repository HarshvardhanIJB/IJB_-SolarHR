import { afterEach, describe, expect, it } from 'vitest';
import { parseEnv } from '../env';
import { registeredChannelSender, resetChannelSenders } from './channels';
import { channelSetup, registerConfiguredSenders } from './config';
import type { MailTransport } from './email';

const email = {
  SMTP_HOST: 'mail.example.test',
  SMTP_USER: 'mailer@example.com',
  SMTP_PASSWORD: 'invented-password-9f3',
  SMTP_FROM: 'hr@example.com',
};
const sms = {
  SMS_GATEWAY_URL: 'https://sms.example.test/send',
  SMS_GATEWAY_AUTH_VALUE: 'invented-gateway-key-77',
};
const env = (over: Record<string, string> = {}) => parseEnv({ NODE_ENV: 'test', ...over });
const transport = (): MailTransport => ({ send: async () => ({ messageId: 'x' }) });

afterEach(() => resetChannelSenders());

describe('channel settings', () => {
  it('says what is not set up, and registers nothing for it', () => {
    expect(channelSetup(env())).toEqual({
      email: 'not_set_up',
      sms: 'not_set_up',
      whatsapp: 'not_set_up',
    });
    expect(registerConfiguredSenders(env(), transport)).toEqual([]);
  });

  it('registers a sender for each channel that is set up', () => {
    expect(registerConfiguredSenders(env({ ...email, ...sms }), transport)).toEqual([
      'email',
      'sms',
    ]);
    expect(channelSetup(env({ ...email, ...sms }), transport)).toMatchObject({
      email: 'ready',
      sms: 'ready',
      whatsapp: 'not_set_up',
    });
    expect(registeredChannelSender('sms')?.needsTemplate).toBe(true);
  });

  it('does not call e-mail ready without a mail library', () => {
    expect(channelSetup(env(email), null).email).toBe('no_library');
    expect(registerConfiguredSenders(env(email), null)).toEqual([]);
  });

  it('sends nothing from a demo site, whatever is set', () => {
    const demo = env({ ...email, ...sms, DEMO_MODE: 'true' });
    expect(channelSetup(demo, transport)).toEqual({
      email: 'demo',
      sms: 'demo',
      whatsapp: 'demo',
    });
    expect(registerConfiguredSenders(demo, transport)).toEqual([]);
  });

  it('refuses a success rule that any reply would match, at start-up', () => {
    for (const rule of ['text:{', 'text:<', 'text: ok', 'anything']) {
      expect(() => env({ ...sms, SMS_GATEWAY_SUCCESS: rule }), rule).toThrow('SMS_GATEWAY_SUCCESS');
    }
    for (const rule of ['text:OK', 'id:data.id', 'equals:type=success']) {
      expect(() => env({ ...sms, SMS_GATEWAY_SUCCESS: rule })).not.toThrow();
    }
  });

  it('names a half-set channel without printing any value', () => {
    for (const source of [
      { SMTP_HOST: email.SMTP_HOST, SMTP_PASSWORD: email.SMTP_PASSWORD },
      { SMS_GATEWAY_AUTH_VALUE: sms.SMS_GATEWAY_AUTH_VALUE },
      { ...sms, SMS_GATEWAY_URL: 'http://sms.example.test/send' },
    ]) {
      let text = '';
      try {
        env(source);
      } catch (error) {
        text = (error as Error).message;
      }
      expect(text).toContain('Invalid environment configuration');
      for (const value of Object.values(source)) expect(text).not.toContain(value);
    }
  });
});
