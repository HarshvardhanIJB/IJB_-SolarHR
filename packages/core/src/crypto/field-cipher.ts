import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

/*
 * Field encryption: AES-256-GCM with a random 96-bit IV per value, and the field's context
 * (org id + purpose) as additional authenticated data, so a ciphertext copied into another org or
 * column fails to decrypt. Envelope: `v1.<keyId>.<iv>.<ciphertext+tag>` (base64url parts).
 *
 * Keys come from a KeyProvider, so an env keyring can be replaced by a KMS-backed provider
 * (envelope encryption with data keys) without touching callers. Rotation: make a new key current,
 * then re-encrypt values whose envelope names an older key (`needsRotation` / `rotate`).
 */

export interface KeyProvider {
  /** Id of the key that encrypts new values. */
  currentKeyId(): Promise<string>;
  /** 32-byte key for `keyId`; throws for unknown ids. */
  getKey(keyId: string): Promise<Uint8Array>;
}

export interface EncryptionContext {
  orgId: string;
  /** Stable name of the field, e.g. `legal_entity_bank_accounts.account_number`. */
  purpose: string;
}

const VERSION = 'v1';
const KEY_ID = /^[A-Za-z0-9_-]+$/;

/** Parses `keyId:base64,keyId:base64` (first = current) into a KeyProvider. */
export function keyringFromString(spec: string): KeyProvider {
  const keys = new Map<string, Uint8Array>();
  let current: string | undefined;
  for (const part of spec.split(',')) {
    const separator = part.indexOf(':');
    const keyId = part.slice(0, separator).trim();
    const key = Buffer.from(part.slice(separator + 1).trim(), 'base64');
    if (separator < 1 || !KEY_ID.test(keyId)) throw new Error('Invalid field encryption key id');
    if (key.length !== 32) throw new Error(`Field encryption key "${keyId}" must be 32 bytes`);
    if (keys.has(keyId)) throw new Error(`Duplicate field encryption key id "${keyId}"`);
    keys.set(keyId, key);
    current ??= keyId;
  }
  if (!current) throw new Error('No field encryption keys configured');
  const currentId = current;
  return {
    currentKeyId: async () => currentId,
    getKey: async (keyId) => {
      const key = keys.get(keyId);
      if (!key) throw new Error(`Unknown field encryption key "${keyId}"`);
      return key;
    },
  };
}

function aad(context: EncryptionContext): Buffer {
  return Buffer.from(`${VERSION}|${context.orgId}|${context.purpose}`, 'utf8');
}

function parseEnvelope(envelope: string) {
  const parts = envelope.split('.');
  if (parts.length !== 4 || parts[0] !== VERSION)
    throw new Error('Not a field-encryption envelope');
  const [, keyId, iv, body] = parts as [string, string, string, string];
  return { keyId, iv: Buffer.from(iv, 'base64url'), body: Buffer.from(body, 'base64url') };
}

export interface FieldCipher {
  encrypt(plaintext: string, context: EncryptionContext): Promise<string>;
  decrypt(envelope: string, context: EncryptionContext): Promise<string>;
  /** Keyed HMAC for equality lookup and duplicate detection; input must already be normalised. */
  blindIndex(normalized: string, scope: { orgId: string; kind: string }): string;
  needsRotation(envelope: string): Promise<boolean>;
  rotate(envelope: string, context: EncryptionContext): Promise<string>;
}

export function createFieldCipher(options: {
  keys: KeyProvider;
  blindIndexKey: Uint8Array;
}): FieldCipher {
  if (options.blindIndexKey.length < 32)
    throw new Error('Blind index key must be at least 32 bytes');
  const { keys, blindIndexKey } = options;

  const cipher: FieldCipher = {
    async encrypt(plaintext, context) {
      const keyId = await keys.currentKeyId();
      const key = await keys.getKey(keyId);
      const iv = randomBytes(12);
      const aes = createCipheriv('aes-256-gcm', key, iv);
      aes.setAAD(aad(context));
      const body = Buffer.concat([aes.update(plaintext, 'utf8'), aes.final(), aes.getAuthTag()]);
      return [VERSION, keyId, iv.toString('base64url'), body.toString('base64url')].join('.');
    },
    async decrypt(envelope, context) {
      const { keyId, iv, body } = parseEnvelope(envelope);
      const key = await keys.getKey(keyId);
      const aes = createDecipheriv('aes-256-gcm', key, iv);
      aes.setAAD(aad(context));
      aes.setAuthTag(body.subarray(body.length - 16));
      return Buffer.concat([aes.update(body.subarray(0, body.length - 16)), aes.final()]).toString(
        'utf8',
      );
    },
    blindIndex(normalized, scope) {
      return createHmac('sha256', blindIndexKey)
        .update(`${scope.orgId}|${scope.kind}|${normalized}`, 'utf8')
        .digest('base64url');
    },
    async needsRotation(envelope) {
      return parseEnvelope(envelope).keyId !== (await keys.currentKeyId());
    },
    async rotate(envelope, context) {
      if (!(await cipher.needsRotation(envelope))) return envelope;
      return cipher.encrypt(await cipher.decrypt(envelope, context), context);
    },
  };
  return cipher;
}
