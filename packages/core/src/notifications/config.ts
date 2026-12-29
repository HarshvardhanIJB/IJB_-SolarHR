import { parseEnv, type Env } from '../env';
import { registeredChannelSender, registerChannelSender, type ExternalChannel } from './channels';
import { createEmailSender, type EmailConfig, type MailTransport } from './email';
import { createGatewaySender, type GatewayConfig } from './gateway';

/*
 * Which channels this deployment can send on, decided by environment variables alone.
 */

export const externalChannels = ['email', 'sms', 'whatsapp'] as const;

export function emailConfigFrom(env: Env): EmailConfig | null {
  const { SMTP_HOST: host, SMTP_USER: user, SMTP_PASSWORD: password, SMTP_FROM: from } = env;
  return host && user && password && from
    ? { host, port: env.SMTP_PORT, user, password, from }
    : null;
}

export function gatewayConfigFrom(env: Env, channel: 'sms' | 'whatsapp'): GatewayConfig | null {
  const prefix = channel === 'sms' ? 'SMS_GATEWAY' : 'WHATSAPP_GATEWAY';
  const url = env[`${prefix}_URL`];
  const authValue = env[`${prefix}_AUTH_VALUE`];
  return url && authValue
    ? {
        url,
        authValue,
        authHeader: env[`${prefix}_AUTH_HEADER`],
        body: env[`${prefix}_BODY`],
        success: env[`${prefix}_SUCCESS`],
      }
    : null;
}

/** Makes the SMTP connection. Null: this build has no mail library, so e-mail cannot be sent. */
export type MailTransportFactory = ((config: EmailConfig) => MailTransport) | null;

export const mailTransportFactory: MailTransportFactory = null;

export type ChannelSetup =
  /** Messages are sent to the configured server. */
  | 'ready'
  /** No settings: nothing is sent, deliveries wait. */
  | 'not_set_up'
  /** Settings are there but this version has no mail library: nothing is sent. */
  | 'no_library'
  /** A demo site: nothing leaves it. */
  | 'demo';

export function channelSetup(
  env: Env,
  factory: MailTransportFactory = mailTransportFactory,
): Record<ExternalChannel, ChannelSetup> {
  if (env.DEMO_MODE) return { email: 'demo', sms: 'demo', whatsapp: 'demo' };
  const gateway = (channel: 'sms' | 'whatsapp') =>
    gatewayConfigFrom(env, channel) ? 'ready' : 'not_set_up';
  return {
    email: !emailConfigFrom(env) ? 'not_set_up' : factory ? 'ready' : 'no_library',
    sms: gateway('sms'),
    whatsapp: gateway('whatsapp'),
  };
}

/** `channelSetup` for code that has the raw variables (the configuration check). */
export function channelSetupFrom(source: Record<string, string | undefined>) {
  return channelSetup(parseEnv(source));
}

/**
 * Registers a sender for every channel that is set up. Called once at the start of the worker and
 * of the web app. A demo site registers none here: nothing it does may leave the system.
 */
export function registerConfiguredSenders(
  env: Env,
  factory: MailTransportFactory = mailTransportFactory,
): ExternalChannel[] {
  if (env.DEMO_MODE) return [];
  const email = emailConfigFrom(env);
  if (email && factory) registerChannelSender(createEmailSender(email, factory(email)));
  for (const channel of ['sms', 'whatsapp'] as const) {
    const config = gatewayConfigFrom(env, channel);
    if (config) registerChannelSender(createGatewaySender(channel, config));
  }
  return externalChannels.filter((channel) => registeredChannelSender(channel));
}
