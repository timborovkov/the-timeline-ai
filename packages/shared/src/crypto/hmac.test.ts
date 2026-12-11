import { createHmac } from 'node:crypto';

import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  constantTimeEqual,
  constantTimeEqualText,
  signJsonToken,
  verifyHmacSha256Hex,
  verifyJsonToken,
} from '#src/crypto/hmac.js';

const SECRET = 's'.repeat(32);

function legacySign(payload: unknown, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

describe('constantTimeEqual', () => {
  it('treats a length mismatch as unequal instead of throwing', () => {
    expect(constantTimeEqual(Buffer.from('abc'), Buffer.from('abcd'))).toBe(false);
    expect(constantTimeEqualText('abc', 'ab')).toBe(false);
    expect(constantTimeEqualText('abc', 'abc')).toBe(true);
  });
});

describe('verifyHmacSha256Hex', () => {
  const expected = createHmac('sha256', SECRET).update('body').digest('hex');

  it('accepts the lowercase hex digest', () => {
    expect(verifyHmacSha256Hex(SECRET, 'body', expected)).toBe(true);
  });

  it('rejects tampering, wrong secrets, truncation and missing signatures', () => {
    expect(verifyHmacSha256Hex(SECRET, 'body!', expected)).toBe(false);
    expect(verifyHmacSha256Hex('wrong-secret', 'body', expected)).toBe(false);
    expect(verifyHmacSha256Hex(SECRET, 'body', expected.slice(0, -2))).toBe(false);
    expect(verifyHmacSha256Hex(SECRET, 'body', expected.toUpperCase())).toBe(false);
    expect(verifyHmacSha256Hex(SECRET, 'body', null)).toBe(false);
    expect(verifyHmacSha256Hex(SECRET, 'body', '')).toBe(false);
  });
});

describe('signed JSON tokens', () => {
  const payload = { token: 'invite', exp: 1_700_000_000_000 };

  it('is byte-identical to the previous cookie and OAuth state format', () => {
    expect(signJsonToken(payload, SECRET)).toBe(legacySign(payload, SECRET));
  });

  it('round-trips and verifies tokens minted by the previous format', () => {
    expect(verifyJsonToken(signJsonToken(payload, SECRET), SECRET)).toEqual(payload);
    expect(verifyJsonToken(legacySign(payload, SECRET), SECRET)).toEqual(payload);
  });

  it('rejects tampered bodies, tampered or truncated MACs and wrong secrets', () => {
    const token = signJsonToken(payload, SECRET);
    const [body, mac] = token.split('.') as [string, string];
    const tamperedBody = Buffer.from(JSON.stringify({ ...payload, token: 'other' })).toString(
      'base64url',
    );
    expect(verifyJsonToken(`${tamperedBody}.${mac}`, SECRET)).toBeUndefined();
    expect(verifyJsonToken(`${body}.${mac.slice(0, -1)}`, SECRET)).toBeUndefined();
    expect(verifyJsonToken(`${body}.${mac}A`, SECRET)).toBeUndefined();
    expect(verifyJsonToken(`${body}.${mac}.extra`, SECRET)).toBeUndefined();
    expect(verifyJsonToken(token, 'w'.repeat(32))).toBeUndefined();
  });

  it('rejects malformed tokens', () => {
    expect(verifyJsonToken('', SECRET)).toBeUndefined();
    expect(verifyJsonToken('no-dot', SECRET)).toBeUndefined();
    expect(verifyJsonToken('.mac', SECRET)).toBeUndefined();
    expect(verifyJsonToken('body.', SECRET)).toBeUndefined();
    const notJson = Buffer.from('not json').toString('base64url');
    const signed = `${notJson}.${createHmac('sha256', SECRET).update(notJson).digest('base64url')}`;
    expect(verifyJsonToken(signed, SECRET)).toBeUndefined();
  });
});
