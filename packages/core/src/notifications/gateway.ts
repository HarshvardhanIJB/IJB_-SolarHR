import { request } from 'node:https';
import { DeliveryError, type ChannelSender, type OutgoingMessage } from './channels';
import {
  acceptedId,
  parseSuccessRule,
  refusesThisMessage,
  replyCode,
  replyShape,
  saysRefused,
  type SuccessRule,
} from './gateway-reply';

/*
 * One generic HTTPS sender for SMS and WhatsApp, set up by environment: an address, the value of
 * an authorization header, one of three body shapes and what an accepting reply looks like. No
 * vendor is built in.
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
  /** What an accepting reply looks like; the shape's own default when absent. */
  success?: string | undefined;
}

/** What acceptance looks like for each shape, unless the site says otherwise. */
export const defaultSuccessRule: Record<GatewayBodyShape, string> = {
  json: 'id:id',
  form: 'id:id',
  'whatsapp-template': 'id:messages.0.id',
};

/** For the whole call, not only for silence on the line. */
const TIMEOUT_MS = 15_000;
const REPLY_LIMIT = 16_384;

export function gatewayBody(
  shape: GatewayBodyShape,
  message: OutgoingMessage,
): { contentType: string; body: string } {
  const template = message.template;
  if (!template) throw new DeliveryError('No template registered.', 'message');
  if (shape === 'form') {
    const form = new URLSearchParams({
      to: message.to,
      template_id: template.id,
      message: message.body,
      reference: message.deliveryId,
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
          reference: message.deliveryId,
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

const SETUP_STATUS = [401, 403, 404, 405, 415];

const coded = (status: number, reply: string) => {
  const code = replyCode(reply);
  return code ? `(${status}, code ${code})` : `(${status})`;
};

/** What a reply means for the delivery: the provider's id when accepted, else the failure. */
export function readReply(
  status: number,
  reply: string,
  rule: SuccessRule,
): string | DeliveryError {
  const at = coded(status, reply);
  if (status >= 200 && status < 300) {
    const refused = saysRefused(reply);
    const id = refused ? null : acceptedId(reply, rule, status);
    if (id) return id;
    if (refused) {
      return refusesThisMessage(reply)
        ? new DeliveryError(`The gateway refused the recipient or the template ${at}.`, 'message')
        : new DeliveryError(`The gateway refused the message ${at}.`, 'channel');
    }
    return new DeliveryError(
      `Not confirmed: the gateway’s reply was not recognised ${at}.`,
      'unrecognised',
      { shape: replyShape(reply) },
    );
  }
  if (SETUP_STATUS.includes(status) || status < 400) {
    return new DeliveryError(`The gateway did not accept the request ${at}.`, 'channel');
  }
  if (status === 408 || status === 504) {
    return new DeliveryError(`Not confirmed: the gateway did not answer in time ${at}.`, 'timeout');
  }
  if (status === 429 || status >= 500) {
    // A 500 or 502 can come after the message was taken.
    return new DeliveryError(
      `The gateway could not take the message just now ${at}.`,
      'temporary',
      {
        maybeSent: status === 500 || status === 502,
      },
    );
  }
  return refusesThisMessage(reply)
    ? new DeliveryError(`The gateway refused the recipient or the template ${at}.`, 'message')
    : new DeliveryError(`The gateway refused the request ${at}.`, 'channel');
}

/** A call that never got an answer: was anything handed over, and is it our setup? */
function connectionFailure(error: unknown, connected: boolean): DeliveryError {
  if (connected) {
    return new DeliveryError('Not confirmed: the gateway did not answer in time.', 'timeout');
  }
  // The error's code alone (ENOTFOUND, CERT_HAS_EXPIRED): its text can hold the address.
  const code = (error as { code?: unknown } | undefined)?.code;
  const named = typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? code : null;
  return new DeliveryError(
    `The gateway could not be reached securely${named ? ` (${named})` : ''}.`,
    named?.includes('CERT') ? 'channel' : 'temporary',
  );
}

export function createGatewaySender(
  channel: 'sms' | 'whatsapp',
  config: GatewayConfig,
  /** Tests only: the certificate of a local fake. It is never read from the environment. */
  options: { ca?: string; timeoutMs?: number } = {},
): ChannelSender {
  const url = new URL(config.url);
  if (url.protocol !== 'https:') throw new Error(`The ${channel} gateway address must be https`);
  const rule = parseSuccessRule(config.success ?? defaultSuccessRule[config.body]);
  return {
    channel,
    needsTemplate: true,
    async send(message) {
      const { contentType, body } = gatewayBody(config.body, message);
      const { status, reply } = await new Promise<{ status: number; reply: string }>(
        (resolve, reject) => {
          // Once the secure connection stands, the gateway may have the message.
          let connected = false;
          let deadline: NodeJS.Timeout | undefined;
          const failed = (error?: unknown) => {
            clearTimeout(deadline);
            reject(connectionFailure(error, connected));
          };
          try {
            const call = request(
              url,
              {
                method: 'POST',
                headers: {
                  'content-type': contentType,
                  'content-length': Buffer.byteLength(body),
                  // The same for every try of one delivery, for a gateway that drops repeats.
                  'idempotency-key': message.deliveryId,
                  [config.authHeader]: config.authValue,
                },
                // A connection of its own, so that "connected" is known.
                agent: false,
                // Always checked, whatever NODE_TLS_REJECT_UNAUTHORIZED says.
                rejectUnauthorized: true,
                ...(options.ca ? { ca: options.ca } : {}),
              },
              (response) => {
                let text = '';
                response.setEncoding('utf8');
                response.on('data', (chunk: string) => {
                  if (text.length <= REPLY_LIMIT) text += chunk;
                });
                response.on('end', () => {
                  clearTimeout(deadline);
                  resolve({ status: response.statusCode ?? 0, reply: text });
                });
                response.on('error', failed);
              },
            );
            deadline = setTimeout(
              () => call.destroy(new Error('timeout')),
              options.timeoutMs ?? TIMEOUT_MS,
            );
            call.on('socket', (socket) => socket.once('secureConnect', () => (connected = true)));
            call.on('error', failed);
            call.end(body);
          } catch {
            // A header value that cannot be sent; the error text would carry the key.
            clearTimeout(deadline);
            reject(
              new DeliveryError('The gateway key setting cannot be sent as a header.', 'channel'),
            );
          }
        },
      );
      // A reply too long to read whole cannot be checked for a refusal.
      if (reply.length > REPLY_LIMIT) {
        throw new DeliveryError(
          `Not confirmed: the gateway’s reply was not recognised (${status}).`,
          'unrecognised',
        );
      }
      const outcome = readReply(status, reply, rule);
      if (outcome instanceof DeliveryError) throw outcome;
      return { providerMessageId: outcome };
    },
  };
}
