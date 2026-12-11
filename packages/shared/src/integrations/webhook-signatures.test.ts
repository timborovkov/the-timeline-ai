import { createHash, createHmac } from 'node:crypto';

import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { verifyGithubWebhookSignature } from '#src/integrations/providers/github.js';
import { verifyDriveChannelToken } from '#src/integrations/providers/google-drive.js';
import { verifyMondayWebhookToken } from '#src/integrations/providers/monday.js';
import { verifySentryWebhookSignature } from '#src/integrations/providers/sentry.js';
import { webhookDeliveryDedupKey } from '#src/integrations/webhooks.js';

const SECRET = 'webhook-secret';
const BODY = '{"action":"opened"}';
const hex = (secret: string, body: string) =>
  createHmac('sha256', secret).update(body).digest('hex');

describe('verifyGithubWebhookSignature', () => {
  const valid = `sha256=${hex(SECRET, BODY)}`;

  it('accepts the sha256= prefixed hex HMAC', () => {
    expect(verifyGithubWebhookSignature(BODY, valid, SECRET)).toBe(true);
  });

  it('rejects tampering, wrong secrets, length mismatches and missing prefixes', () => {
    expect(verifyGithubWebhookSignature(`${BODY} `, valid, SECRET)).toBe(false);
    expect(verifyGithubWebhookSignature(BODY, valid, 'other-secret')).toBe(false);
    expect(verifyGithubWebhookSignature(BODY, valid.slice(0, -1), SECRET)).toBe(false);
    expect(verifyGithubWebhookSignature(BODY, `${valid}00`, SECRET)).toBe(false);
    expect(verifyGithubWebhookSignature(BODY, hex(SECRET, BODY), SECRET)).toBe(false);
    expect(verifyGithubWebhookSignature(BODY, null, SECRET)).toBe(false);
  });
});

describe('verifySentryWebhookSignature', () => {
  const valid = hex(SECRET, BODY);

  it('accepts the bare hex HMAC', () => {
    expect(verifySentryWebhookSignature(BODY, valid, SECRET)).toBe(true);
  });

  it('rejects tampering, wrong secrets and length mismatches', () => {
    expect(verifySentryWebhookSignature(`${BODY} `, valid, SECRET)).toBe(false);
    expect(verifySentryWebhookSignature(BODY, valid, 'other-secret')).toBe(false);
    expect(verifySentryWebhookSignature(BODY, valid.slice(2), SECRET)).toBe(false);
    expect(verifySentryWebhookSignature(BODY, null, SECRET)).toBe(false);
  });
});

describe('verifyMondayWebhookToken', () => {
  it('accepts only the exact configured token', () => {
    expect(verifyMondayWebhookToken(SECRET, SECRET)).toBe(true);
    expect(verifyMondayWebhookToken(`${SECRET}x`, SECRET)).toBe(false);
    expect(verifyMondayWebhookToken(SECRET.slice(1), SECRET)).toBe(false);
    expect(verifyMondayWebhookToken('', SECRET)).toBe(false);
    expect(verifyMondayWebhookToken(null, SECRET)).toBe(false);
  });
});

describe('verifyDriveChannelToken', () => {
  const integrationId = '6f1d2a5e-1c4b-4d1f-9b7a-3e2f1a0b9c8d';
  const minted = `${integrationId}.${hex(SECRET, integrationId)}`;

  it('accepts tokens in the minted channel format', () => {
    expect(verifyDriveChannelToken(minted, SECRET)).toBe(integrationId);
  });

  it('rejects swapped ids, wrong secrets, truncated MACs and malformed tokens', () => {
    const otherId = '0a1b2c3d-1c4b-4d1f-9b7a-3e2f1a0b9c8d';
    expect(verifyDriveChannelToken(`${otherId}.${hex(SECRET, integrationId)}`, SECRET)).toBeNull();
    expect(verifyDriveChannelToken(minted, 'other-secret')).toBeNull();
    expect(verifyDriveChannelToken(minted.slice(0, -1), SECRET)).toBeNull();
    expect(verifyDriveChannelToken(`${minted}.extra`, SECRET)).toBeNull();
    expect(verifyDriveChannelToken(integrationId, SECRET)).toBeNull();
    expect(verifyDriveChannelToken(`.${hex(SECRET, '')}`, SECRET)).toBeNull();
  });
});

describe('webhookDeliveryDedupKey', () => {
  it('prefers the provider delivery id and otherwise hashes the body', () => {
    expect(webhookDeliveryDedupKey('github', BODY, 'abc')).toBe('github:delivery:abc');
    expect(webhookDeliveryDedupKey('sentry', BODY, null)).toBe(
      `sentry:body:${createHash('sha256').update(BODY).digest('hex')}`,
    );
  });
});
