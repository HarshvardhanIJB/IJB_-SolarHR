/*
 * Reading a gateway's answer. A message counts as sent only on a positive sign of acceptance that
 * each body shape declares (and the site may override): a message id at a named place, a named
 * field with a named value, or a text reply beginning with a named word. Everything else is not
 * sent. Nothing of the reply is kept beyond an id or a short error code.
 */

export type SuccessRule =
  | { kind: 'id'; path: string }
  | { kind: 'equals'; path: string; value: string }
  | { kind: 'text'; word: string };

/**
 * `id:messages.0.id`, `equals:status=success` or `text:OK`; also what the variables accept. The
 * word begins with a letter or digit: `text:{` would take any JSON reply.
 */
export const SUCCESS_RULE =
  /^(id:[A-Za-z0-9_.-]+|equals:[A-Za-z0-9_.-]+=[^=]{1,60}|text:[A-Za-z0-9].{0,59})$/;

export function parseSuccessRule(rule: string): SuccessRule {
  const at = rule.indexOf(':');
  const rest = rule.slice(at + 1);
  if (rule.startsWith('id:')) return { kind: 'id', path: rest };
  if (rule.startsWith('text:')) return { kind: 'text', word: rest };
  const eq = rest.indexOf('=');
  return { kind: 'equals', path: rest.slice(0, eq), value: rest.slice(eq + 1) };
}

export function parsedReply(body: string): unknown {
  try {
    const value: unknown = JSON.parse(body);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

const at = (value: unknown, path: string): unknown =>
  path
    .split('.')
    .reduce<unknown>(
      (node, key) =>
        node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined,
      value,
    );

const scalar = (value: unknown): string | null =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : null;

/** The provider's id for the message when the reply shows acceptance, else null. */
export function acceptedId(body: string, rule: SuccessRule, status: number): string | null {
  const fallback = `http-${status}`;
  if (rule.kind === 'text') {
    const text = body.trim().toLowerCase();
    const word = rule.word.toLowerCase();
    const next = text.charAt(word.length);
    return text.startsWith(word) && !/[a-z0-9]/.test(next) ? fallback : null;
  }
  const reply = parsedReply(body);
  const found = scalar(at(reply, rule.path));
  if (rule.kind === 'equals') {
    return found?.toLowerCase() === rule.value.toLowerCase() ? fallback : null;
  }
  if (!found || found === 'false' || found === '0') return null;
  return statusAllows(reply, rule.path) ? found.slice(0, 200) : null;
}

const SUCCESS_WORDS =
  /^(success|succeeded|successful|ok|accepted|queued|enqueued|submitted|sent|delivered|pending|processing|created|held_for_quality_assessment|true|0|200|201|202)$/;

/** A status beside the id, or on the reply itself, must say something that means success. */
function statusAllows(reply: unknown, idPath: string): boolean {
  const beside = idPath.includes('.') ? at(reply, idPath.slice(0, idPath.lastIndexOf('.'))) : null;
  return [beside, reply].every((node) => {
    if (!node || typeof node !== 'object') return true;
    return Object.entries(node).every(([name, value]) => {
      const word = scalar(value);
      return !/^(message_?)?status$/i.test(name) || word === null
        ? true
        : SUCCESS_WORDS.test(word.toLowerCase());
    });
  });
}

/** The reply's field names (never a value), for writing the success setting. */
export function replyShape(body: string): string {
  const reply = parsedReply(body);
  if (!reply) {
    const text = body.trim();
    return !text ? 'an empty reply' : text.startsWith('<') ? 'XML or a web page' : 'plain text';
  }
  const paths: string[] = [];
  const walk = (node: object, prefix: string, depth: number) => {
    for (const [name, value] of Object.entries(node)) {
      // A field name with digits or signs could be a number or an address: left out.
      if (paths.length >= 12 || !/^([A-Za-z_-]{1,30}|0)$/.test(name)) continue;
      const path = prefix ? `${prefix}.${name}` : name;
      if (value && typeof value === 'object' && depth < 3) walk(value, path, depth + 1);
      else paths.push(path);
    }
  };
  walk(reply, '', 0);
  return paths.length ? paths.join(', ') : 'no readable field names';
}

const NO_ERROR = /^(|0+|false|null|none|ok|success)$/;

/** Words that say "refused", at any depth. They overrule a positive sign. */
function refusedIn(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== 'object' || depth > 4) return false;
  return Object.entries(value).some(([name, inner]) => {
    const key = name.toLowerCase().replaceAll('_', '');
    const word = scalar(inner)?.toLowerCase() ?? null;
    if (key === 'error' || key === 'errors') {
      if (word !== null) return !NO_ERROR.test(word);
      return Array.isArray(inner) ? inner.length > 0 : !!inner && Object.keys(inner).length > 0;
    }
    if (key === 'errorcode' && word !== null) return !NO_ERROR.test(word);
    if (['success', 'ok', 'return'].includes(key) && word !== null) {
      return /^(false|0|no)$/.test(word);
    }
    if (['status', 'type', 'messagestatus'].includes(key) && word !== null) {
      return /^(false|error|errored|fail|failed|failure|rejected|undelivered|invalid|denied)$/.test(
        word,
      );
    }
    return refusedIn(inner, depth + 1);
  });
}

export function saysRefused(body: string): boolean {
  const reply = parsedReply(body);
  if (reply) return refusedIn(reply);
  return /^\W*(err|error|fail|invalid|rejected|denied|unauthori[sz]ed)/i.test(body.trim());
}

const SUBJECT = 'mobile(?:\\s*no)?|number|recipient|msisdn|phone(?:\\s*number)?|template';
const WRONG =
  'invalid|wrong|unknown|unregistered|rejected|blocked|dnd|not\\s+(?:a\\s+)?(?:valid|registered|found|approved|reachable)|not\\s+in\\s+(?:the\\s+)?allowed';
const NAMES_THE_MESSAGE = new RegExp(
  `\\b(?:${WRONG})\\b[^"{}]{0,30}\\b(?:${SUBJECT})\\b|\\b(?:${SUBJECT})\\b[^"{}]{0,30}\\b(?:${WRONG})\\b`,
  'i',
);

/**
 * Whether a refusal names the recipient or the content (a bad number, a rejected template) rather
 * than the account. The text is only looked at here; none of it is stored.
 */
export const refusesThisMessage = (body: string): boolean =>
  // `invalid_number` is two words to a person.
  NAMES_THE_MESSAGE.test(body.replaceAll('_', ' '));

/** A short error code from the reply, safe to store: never a long run of digits, never words. */
export function replyCode(body: string): string | null {
  const reply = parsedReply(body);
  for (const path of [
    'errorCode',
    'error_code',
    'ErrorCode',
    'error.code',
    'errors.0.code',
    'code',
  ]) {
    const value = scalar(at(reply, path));
    if (value && /^[A-Za-z0-9_.-]{1,12}$/.test(value) && !/\d{7,}/.test(value)) return value;
  }
  return null;
}
