import ipaddr from 'ipaddr.js';

function normalizeNumericIpv4(host: string): string | null {
  // Reject anything with non-IPv4-ish characters first.
  if (!/^[0-9a-fx.]+$/i.test(host)) return null;
  const parts = host.split('.');
  if (parts.length > 4 || parts.length < 1) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (p === '') return null;
    let n: number;
    if (/^0x[0-9a-f]+$/i.test(p)) n = Number.parseInt(p.slice(2), 16);
    else if (/^0[0-7]+$/.test(p)) n = Number.parseInt(p, 8);
    else if (/^[0-9]+$/.test(p)) n = Number.parseInt(p, 10);
    else return null;
    if (!Number.isFinite(n) || n < 0) return null;
    nums.push(n);
  }
  // Per inet_aton: 1 part = 32-bit int; 2 parts = a.bbb (24-bit); 3 parts
  // = a.b.cc (16-bit); 4 parts = a.b.c.d.
  const [a, b, c, d] = nums;
  let packed: number;
  if (a === undefined) return null;
  if (nums.length === 1) {
    if (a > 0xffffffff) return null;
    packed = a;
  } else if (nums.length === 2) {
    if (b === undefined || a > 0xff || b > 0xffffff) return null;
    packed = (a << 24) | b;
  } else if (nums.length === 3) {
    if (b === undefined || c === undefined || a > 0xff || b > 0xff || c > 0xffff) return null;
    packed = (a << 24) | (b << 16) | c;
  } else {
    if (b === undefined || c === undefined || d === undefined) return null;
    if (a > 0xff || b > 0xff || c > 0xff || d > 0xff) return null;
    packed = ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
  }
  return [
    (packed >>> 24) & 0xff,
    (packed >>> 16) & 0xff,
    (packed >>> 8) & 0xff,
    packed & 0xff,
  ].join('.');
}

function rangeLabel(range: string): string {
  const label = range.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();
  return `${label.charAt(0).toUpperCase()}${label.slice(1)}`;
}

/**
 * Returns an error for any address that is not globally routable unicast.
 * `ipaddr.process` normalizes IPv4-mapped IPv6 before classification so
 * `::ffff:127.0.0.1` cannot bypass the IPv4 loopback guard.
 */
export function validatePublicIpAddress(rawAddress: string): string | null {
  const address =
    rawAddress.startsWith('[') && rawAddress.endsWith(']') ? rawAddress.slice(1, -1) : rawAddress;
  if (!ipaddr.isValid(address)) return 'Invalid IP address';
  const parsed = ipaddr.process(address);
  const range = parsed.range();
  return range === 'unicast' ? null : `${rangeLabel(range)} address is not a public unicast target`;
}

export function validatePublicUrl(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return 'Invalid URL';
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return 'URL must use http or https';
  }
  const rawHost = parsed.hostname.toLowerCase();
  // If the host parses as a numeric IPv4 (any form: decimal, octal, hex,
  // shorthand), re-emit it as a dotted-quad so the range checks below
  // catch encoded metadata addresses like 2852039166 (= 169.254.169.254).
  const host = normalizeNumericIpv4(rawHost) ?? rawHost;
  if (process.env.NODE_ENV === 'production') {
    if (parsed.protocol === 'http:') return 'http:// not allowed in production (use https)';
    if (host.endsWith('.local') || host.endsWith('.internal')) {
      return 'Internal hosts not allowed';
    }
    if (host === 'localhost') return 'Loopback host is not a public target';
    const address = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
    if (ipaddr.isValid(address)) return validatePublicIpAddress(address);
  }
  return null;
}
