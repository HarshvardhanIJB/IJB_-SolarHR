import { request } from 'node:https';
import { DeliveryError, type ChannelSender, type OutgoingMessage } from './channels';
import { findSensitiveValue } from './guard';

/*
 * One generic HTTPS sender for SMS and WhatsApp, set up by environment: an address, the value of
 * an authorization header and one of three body shapes. No vendor is built in.
 *
 * Nothing is logged here, and no error text carries a phone number, the address called (some
 * providers put a key in it) or the gateway's reply.
 */

export const smsBodyShapes = ['json', 'form'] as const;
export const whatsappBodyShapes = ['json', 'form', 'whatsapp-template'] as const;
export type GatewayBodyShape = (typeof whatsappBodyShapes)[number];

export interface GatewayConfig {
  url: string;
  authHeader: string;
  authValue: string;
  body: GatewayBodyShape;
}

const TIMEOUT_MS = 15_000;
const REPLY_LIMIT = 16_384;

export function gatewayBody(
  shape: GatewayBodyShape,
  message: OutgoingMessage,
): { contentType: string; body: string } {
  const template = message.template;
  if (!template) throw new DeliveryError('No template registered.', true);
  if (shape === 'form') {
    const form = new URLSearchParams({
      to: message.to,
      template_id: template.id,
      message: message.body,
    });
    template.values.forEach((value, index) => form.set(`var${index + 1}`, value));
    return { contentType: 'application/x-www-form-urlencoded', body: form.toString() };
  }
  const json =
    shape === 'json'
      ? {
          to: message.to,
          templateId: template.id,
          variables: template.values,
          message: message.body,
        }
      : {
          messaging_product: 'whatsapp',
          to: message.to.replace(/^\+/, ''),
          type: 'template',
          template: {
            name: template.id,
            language: { code: 'en' },
            components: template.values.length
              ? [
                  {
                    type: 'body',
                    parameters: template.values.map((text) => ({ type: 'text', text })),
                  },
                ]
              : [],
          },
        };
  return { contentType: 'application/json', body: JSON.stringify(json) };
}

function parsed(reply: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(reply);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Some gateways answer 200 and say in the body that they refused. Each words it its own way, so
 * anything that reads as a refusal is one: a message wrongly shown as failed gets looked at, one
 * wrongly shown as sent never does.
 */
function saysRefused(body: string, reply: Record<string, unknown> | null): boolean {
  if (!reply) return /^\W*(error|fail|invalid|rejected|denied|unauthori[sz]ed)/i.test(body.trim());
  return Object.entries(reply).some(([name, value]) => {
    const key = name.toLowerCase();
    const word = String(value).toLowerCase();
    if (key === 'error' || key === 'errors') {
      const empty = Array.isArray(value) ? value.length === 0 : !value || word === 'false';
      return !empty && word !== '0' && word !== 'none';
    }
    if (['success', 'ok', 'return'].includes(key)) return word === 'false';
    if (['status', 'type'].includes(key)) {
      return /^(false|error|fail|failed|failure|rejected)$/.test(word);
    }
    return false;
  });
}

function replyId(reply: Record<string, unknown> | null): string | null {
  const first = Array.isArray(reply?.['messages']) ? (reply['messages'] as unknown[])[0] : null;
  const value =
    reply?.['id'] ??
    reply?.['messageId'] ??
    reply?.['message_id'] ??
    reply?.['request_id'] ??
    (first as { id?: unknown } | null)?.id;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const id = String(value).slice(0, 200);
  return findSensitiveValue(id) ? null : id;
}

/** What an HTTP status means for the delivery; null when the gateway took the message. */
export function gatewayFailure(status: number): DeliveryError | null {
  if (status >= 200 && status < 300) return null;
  if (status === 401 || status === 403) {
    return new DeliveryError(`The gateway did not accept the key (${status}).`, false);
  }
  if ([408, 425, 429].includes(status) || status >= 500 || status < 400) {
    return new DeliveryError(`The gateway could not take the message just now (${status}).`, false);
  }
  return new DeliveryError(`The gateway refused the message (${status}).`, true);
}

export function createGatewaySender(
  channel: 'sms' | 'whatsapp',
  config: GatewayConfig,
  /** Tests only: the certificate of a local fake. It is never read from the environment. */
  options: { ca?: string; timeoutMs?: number } = {},
): ChannelSender {
  const url = new URL(config.url);
  if (url.protocol !== 'https:') throw new Error(`The ${channel} gateway address must be https`);
  return {
    channel,
    needsTemplate: true,
    async send(message) {
      const { contentType, body } = gatewayBody(config.body, message);
      const { status, reply } = await new Promise<{ status: number; reply: string }>(
        (resolve, reject) => {
          // The error's code alone (ENOTFOUND, CERT_HAS_EXPIRED): its text can hold the address.
          const failed = (error?: unknown) => {
            const code = (error as { code?: unknown } | undefined)?.code;
            const named = typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? ` (${code})` : '';
            reject(new DeliveryError(`The gateway could not be reached securely${named}.`, false));
          };
          try {
            const call = request(
              url,
              {
                method: 'POST',
                headers: {
                  'content-type': contentType,
                  'content-length': Buffer.byteLength(body),
                  [config.authHeader]: config.authValue,
                },
                // Always checked, whatever NODE_TLS_REJECT_UNAUTHORIZED says.
                rejectUnauthorized: true,
                ...(options.ca ? { ca: options.ca } : {}),
                timeout: options.timeoutMs ?? TIMEOUT_MS,
              },
              (response) => {
                let text = '';
                response.setEncoding('utf8');
                response.on('data', (chunk: string) => {
                  if (text.length <= REPLY_LIMIT) text += chunk;
                });
                response.on('end', () =>
                  resolve({ status: response.statusCode ?? 0, reply: text }),
                );
                response.on('error', failed);
              },
            );
            call.on('timeout', () => call.destroy(new Error('timeout')));
            call.on('error', failed);
            call.end(body);
          } catch {
            // A header value that cannot be sent; the error text would carry the key.
            reject(new DeliveryError('The gateway key setting cannot be sent as a header.', false));
          }
        },
      );
      const failure = gatewayFailure(status);
      if (failure) throw failure;
      // A reply too long to read whole cannot be checked for a refusal.
      if (reply.length > REPLY_LIMIT) {
        throw new DeliveryError(`The gateway's reply could not be read (${status}).`, true);
      }
      const answer = parsed(reply);
      if (saysRefused(reply, answer)) {
        throw new DeliveryError(`The gateway refused the message (${status}).`, true);
      }
      return { providerMessageId: replyId(answer) ?? `http-${status}` };
    },
  };
}
