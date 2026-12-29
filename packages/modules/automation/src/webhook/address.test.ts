import { describe, expect, it } from 'vitest';
import { checkWebhookUrl, isRefusedAddress } from './address';

describe('addresses a webhook may not reach', () => {
  it.each([
    '0.0.0.0',
    '10.1.2.3',
    '100.64.0.1',
    '127.0.0.1',
    '127.255.255.254',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '198.18.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:8.8.8.8',
    'fe80::1',
    'fe80::1%en0',
    'fc00::1',
    'fd12:3456::1',
    'ff02::1',
    '64:ff9b::7f00:1',
    '2001::1',
    '2002:7f00:1::1',
    '2001:db8::1',
    'not-an-address',
  ])('refuses %s', (address) => {
    expect(isRefusedAddress(address)).toBe(true);
  });

  it.each(['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111', '2a00:1450:4001::1'])(
    'allows the public address %s',
    (address) => {
      expect(isRefusedAddress(address)).toBe(false);
    },
  );
});

describe('addresses as typed', () => {
  const problem = (url: string) => {
    const result = checkWebhookUrl(url);
    return 'problem' in result ? result.problem : null;
  };

  it('takes HTTPS on port 443 at a public name', () => {
    expect(problem('https://hooks.example.com/solarhr')).toBeNull();
    expect(problem('https://hooks.example.com:443/x?a=1')).toBeNull();
  });

  it.each([
    ['hooks.example.com', 'invalid'],
    ['http://hooks.example.com', 'not_https'],
    ['file:///etc/passwd', 'not_https'],
    ['https://hooks.example.com:8443', 'port'],
    ['https://user:secret@hooks.example.com', 'credentials'],
    ['https://localhost/x', 'address'],
    ['https://app.localhost', 'address'],
    ['https://printer.local', 'address'],
    ['https://db.internal', 'address'],
    ['https://intranet', 'address'],
    ['https://127.0.0.1', 'address'],
    // The URL parser turns these into dotted addresses before they are checked.
    ['https://2130706433', 'address'],
    ['https://0x7f.1', 'address'],
    ['https://[::1]', 'address'],
    ['https://[::ffff:169.254.169.254]', 'address'],
    ['https://169.254.169.254/latest/meta-data', 'address'],
  ])('refuses %s (%s)', (url, expected) => {
    expect(problem(url)).toBe(expected);
  });
});
