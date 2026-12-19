// The visitor a per-visitor limit counts. Behind our own proxies each request comes from
// loopback, so the public site passes on the address Cloudflare gave it, in
// CLIENT_ADDRESS_HEADER. Only a loopback peer may name an address: our proxies set the
// header themselves and never pass on a visitor's own. An IPv6 visitor counts by /64, the
// block one connection usually holds, so a new address in it is not a new visitor.
// The address stays in memory, in the counters of the limits, and is never written.
import {isIP} from 'node:net';
import ipaddr from 'ipaddr.js';
import {CLIENT_ADDRESS_HEADER} from './public-proxy.mjs';

export {CLIENT_ADDRESS_HEADER};
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** @param {string} address */
export function visitorKey(address) {
  try {
    let parsed = ipaddr.parse(address);
    if (parsed.kind() === 'ipv6' && /** @type {ipaddr.IPv6} */ (parsed).isIPv4MappedAddress()) parsed = /** @type {ipaddr.IPv6} */ (parsed).toIPv4Address();
    return parsed.kind() === 'ipv6' ? parsed.toNormalizedString().split(':').slice(0, 4).join(':') + '::/64' : parsed.toString();
  } catch {
    return String(address || '');
  }
}

/** A trusted address named by our own proxy, or undefined. */
export function namedClient(value) {
  return typeof value === 'string' && isIP(value) ? value : undefined;
}

/** @param {{socket?: {remoteAddress?: string}, headers?: Record<string, string | string[] | undefined>}} req */
export function clientAddress(req) {
  const peer = req.socket?.remoteAddress || '';
  const named = LOOPBACK.has(peer) ? namedClient(req.headers?.[CLIENT_ADDRESS_HEADER]) : undefined;
  return visitorKey(named || peer);
}
