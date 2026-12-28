import { BlockList, isIP } from 'node:net';

/*
 * Where a webhook may go (server-side request forgery). Only public unicast addresses: the list is
 * checked against the address literal when an endpoint is saved, and again against every address
 * the name resolves to at the moment of connecting (send.ts pins the connection to one that passed).
 */

const v4 = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, cloud metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved and broadcast
] as const) {
  v4.addSubnet(net, prefix, 'ipv4');
}

// IPv6 is allow-listed instead: global unicast only, minus the ranges that tunnel or document.
const v6Global = new BlockList();
v6Global.addSubnet('2000::', 3, 'ipv6');
const v6Refused = new BlockList();
for (const [net, prefix] of [
  ['2001::', 23], // protocol assignments, Teredo among them
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4: carries an IPv4 address inside
  ['3fff::', 20], // documentation
] as const) {
  v6Refused.addSubnet(net, prefix, 'ipv6');
}

/** True when nothing may be sent to `address`. Anything that is not an address is refused. */
export function isRefusedAddress(address: string): boolean {
  // A zone id ("fe80::1%en0") only exists on local addresses.
  if (address.includes('%')) return true;
  const family = isIP(address);
  if (family === 4) return v4.check(address, 'ipv4');
  if (family === 6) {
    return !v6Global.check(address, 'ipv6') || v6Refused.check(address, 'ipv6');
  }
  return true;
}

export type UrlProblem = 'invalid' | 'not_https' | 'port' | 'credentials' | 'address';

const LOCAL_NAMES = /(^|\.)(localhost|local|internal|localdomain|home\.arpa)$/i;

/**
 * Checks an endpoint address as typed: HTTPS on port 443, no user name or password, and not a name
 * or literal that can only mean this machine or a private network. A name that resolves to a
 * private address is caught when connecting.
 */
export function checkWebhookUrl(raw: string): { url: URL } | { problem: UrlProblem } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { problem: 'invalid' };
  }
  if (url.protocol !== 'https:') return { problem: 'not_https' };
  if (url.port !== '' && url.port !== '443') return { problem: 'port' };
  if (url.username || url.password) return { problem: 'credentials' };
  const host = hostOf(url);
  if (!host) return { problem: 'invalid' };
  if (isIP(host)) return isRefusedAddress(host) ? { problem: 'address' } : { url };
  const name = host.replace(/\.+$/, '');
  // A name with no dot resolves inside the local network.
  if (!name.includes('.') || LOCAL_NAMES.test(name)) return { problem: 'address' };
  return { url };
}

/** The host without the brackets of an IPv6 literal. */
export function hostOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '');
}
