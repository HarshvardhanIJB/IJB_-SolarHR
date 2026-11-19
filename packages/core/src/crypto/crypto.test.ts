import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createFieldCipher, keyringFromString } from './field-cipher';
import {
  blindIndexOf,
  isValidSensitive,
  maskSensitive,
  normalizeSensitive,
  sealSensitive,
} from './sensitive';

const key = () => randomBytes(32).toString('base64');
const ctx = { orgId: 'org-1', purpose: 'employees.pan' };

describe('field cipher', () => {
  const blindIndexKey = randomBytes(32);
  const k1 = key();
  const cipher = createFieldCipher({ keys: keyringFromString(`k1:${k1}`), blindIndexKey });

  it('round-trips and never stores the plaintext', async () => {
    const envelope = await cipher.encrypt('ABCDE1234F', ctx);
    expect(envelope).toMatch(/^v1\.k1\./);
    expect(envelope).not.toContain('ABCDE1234F');
    expect(await cipher.decrypt(envelope, ctx)).toBe('ABCDE1234F');
    expect(await cipher.encrypt('ABCDE1234F', ctx)).not.toBe(envelope); // random IV
  });

  it('rejects tampering and a different org or field context', async () => {
    const envelope = await cipher.encrypt('secret', ctx);
    const parts = envelope.split('.');
    const body = Buffer.from(parts[3]!, 'base64url');
    body[0] = body[0]! ^ 1;
    parts[3] = body.toString('base64url');
    await expect(cipher.decrypt(parts.join('.'), ctx)).rejects.toThrow();
    await expect(cipher.decrypt(envelope, { ...ctx, orgId: 'org-2' })).rejects.toThrow();
    await expect(cipher.decrypt(envelope, { ...ctx, purpose: 'other' })).rejects.toThrow();
  });

  it('rotates keys: old values stay readable and can be re-encrypted', async () => {
    const old = await cipher.encrypt('123412341234', ctx);
    const rotated = createFieldCipher({
      keys: keyringFromString(`k2:${key()},k1:${k1}`),
      blindIndexKey,
    });
    expect(await rotated.needsRotation(old)).toBe(true);
    const fresh = await rotated.rotate(old, ctx);
    expect(fresh).toMatch(/^v1\.k2\./);
    expect(await rotated.decrypt(fresh, ctx)).toBe('123412341234');
    expect(await rotated.decrypt(old, ctx)).toBe('123412341234');
    expect(await rotated.needsRotation(fresh)).toBe(false);
  });

  it('builds org-specific, deterministic blind indexes', () => {
    const a = cipher.blindIndex('ABCDE1234F', { orgId: 'org-1', kind: 'pan' });
    expect(cipher.blindIndex('ABCDE1234F', { orgId: 'org-1', kind: 'pan' })).toBe(a);
    expect(cipher.blindIndex('ABCDE1234F', { orgId: 'org-2', kind: 'pan' })).not.toBe(a);
    expect(a).not.toContain('1234');
    expect(blindIndexOf(cipher, { orgId: 'org-1', kind: 'pan', value: 'abcde 1234f' })).toBe(a);
  });

  it('rejects malformed keyrings', () => {
    expect(() => keyringFromString('k1:short')).toThrow(/32 bytes/);
    expect(() => keyringFromString(`k1:${key()},k1:${key()}`)).toThrow(/Duplicate/);
  });
});

describe('sensitive values', () => {
  const cipher = createFieldCipher({
    keys: keyringFromString(`k1:${key()}`),
    blindIndexKey: randomBytes(32),
  });

  it('validates Aadhaar (Verhoeff), PAN and bank account formats', () => {
    expect(isValidSensitive('aadhaar', '234123412346')).toBe(true);
    expect(isValidSensitive('aadhaar', '234123412345')).toBe(false);
    expect(isValidSensitive('aadhaar', '123412341234')).toBe(false);
    expect(isValidSensitive('pan', normalizeSensitive('pan', 'abcde1234f'))).toBe(true);
    expect(isValidSensitive('pan', 'ABCD1234F')).toBe(false);
    expect(
      isValidSensitive('bank_account', normalizeSensitive('bank_account', '0001 1122 2333')),
    ).toBe(true);
  });

  it('masks from the last four characters', () => {
    expect(maskSensitive('aadhaar', '2346')).toBe('XXXX XXXX 2346');
    expect(maskSensitive('pan', '234F')).toBe('XXXXXX234F');
    expect(maskSensitive('bank_account', '2333')).toBe('XXXXXX2333');
    expect(maskSensitive('salary', null)).toBe('••••••');
  });

  it('seals a value into envelope, blind index and last four', async () => {
    const sealed = await sealSensitive(cipher, {
      orgId: 'org-1',
      kind: 'aadhaar',
      purpose: 'people.aadhaar',
      value: '2341 2341 2346',
    });
    expect(sealed.last4).toBe('2346');
    expect(sealed.enc).not.toContain('234123412346');
    expect(await cipher.decrypt(sealed.enc, { orgId: 'org-1', purpose: 'people.aadhaar' })).toBe(
      '234123412346',
    );
    await expect(
      sealSensitive(cipher, { orgId: 'org-1', kind: 'pan', purpose: 'x', value: 'bad' }),
    ).rejects.toThrow();
  });
});
