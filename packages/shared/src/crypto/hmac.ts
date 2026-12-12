import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

export function hmacSha256Hex(key: string | Buffer, data: string): string {
  return createHmac('sha256', key).update(data).digest('hex');
}

export function sha256Hex(data: string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** `timingSafeEqual` throws on length mismatch; a mismatch is simply unequal here. */
export function constantTimeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

export function constantTimeEqualText(a: string, b: string): boolean {
  return constantTimeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/** Compares a provided hex signature text against HMAC-SHA256(key, data) in lowercase hex. */
export function verifyHmacSha256Hex(
  key: string | Buffer,
  data: string,
  signatureHex: string | null | undefined,
): boolean {
  if (!signatureHex) return false;
  return constantTimeEqualText(hmacSha256Hex(key, data), signatureHex);
}

/** `<base64url(JSON)>.<base64url(HMAC-SHA256(secret, body))>` used by signed cookies and OAuth state. */
export function signJsonToken(payload: unknown, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${body}.${hmacSha256(secret, body).toString('base64url')}`;
}

/** Returns the decoded payload, or `undefined` for a malformed, tampered or unparseable token. */
export function verifyJsonToken(raw: string, secret: string): unknown {
  const dot = raw.indexOf('.');
  if (dot <= 0) return undefined;
  const body = raw.slice(0, dot);
  const mac = raw.slice(dot + 1);
  if (!mac) return undefined;
  if (!constantTimeEqualText(hmacSha256(secret, body).toString('base64url'), mac)) return undefined;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
}
