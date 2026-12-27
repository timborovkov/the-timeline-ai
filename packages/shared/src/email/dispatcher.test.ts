import { PGlite } from '@electric-sql/pglite';
import {
  billingUsageLedger,
  documentVersions,
  documents,
  rawEvents,
  reconciliationEvidence,
  teamMembers,
  teams,
  teamVisibilityDefaults,
  users,
} from '@timeline/db';
import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';

import { insertRestrictedFreeBillingAccount } from '#src/billing/capacity.js';
import { CAPACITY_BY_PLAN } from '#src/billing/catalog.js';
import { createBillingScope } from '#src/billing/scope.js';
import {
  flushDeferredEmailEnrichment,
  handleInbound,
  type EmailAttachmentDeps,
} from '#src/email/dispatcher.js';
import type { InboundEmail } from '#src/email/inbound-schema.js';
import { withTeam } from '#src/team-scope.js';
import { applyDbMigrations } from '#src/test/pglite.js';
import { textQueueDeps } from '#src/test/queue-deps.js';

const FREE_DOCUMENT_CAP = CAPACITY_BY_PLAN.free.documents ?? 0;
const TEAM_ID = '11111111-1111-1111-1111-111111111111';
const OTHER_TEAM_ID = '22222222-2222-2222-2222-222222222222';
const USER_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

function inboundPayload(messageId: string): InboundEmail {
  return {
    providerId: `resend-${messageId}`,
    sentAt: '2026-05-27T09:00:00Z',
    subject: 'Vendor note',
    from: 'vendor@example.net',
    fromName: 'Vendor',
    fromAddress: { email: 'vendor@example.net', name: 'Vendor' },

    toAddresses: [{ email: 'team-a@inbound.test', name: 'Team A' }],

    ccAddresses: [],

    bccAddresses: [],

    text: 'Please review this.',
    html: '',

    headers: [{ name: 'Message-ID', value: `<${messageId}@example.net>` }],
    attachments: [],
    receivedFor: [],
    authentication: null,
    attachmentsDropped: [],
  };
}

function attachment(name: string, contentType: string, body = 'hello') {
  const bytes = Buffer.from(body);
  return {
    name: name,
    content: bytes,
    contentType: contentType,
    size: bytes.length,
    contentId: '',
  };
}

function attachmentDeps() {
  return {
    uploadAttachment: vi.fn().mockResolvedValue(undefined),
    uploadAudio: vi.fn().mockResolvedValue(undefined),
    enqueueTranscribe: vi
      .fn<EmailAttachmentDeps['enqueueTranscribe']>()
      .mockResolvedValue(undefined),
    buildAttachmentKey: vi.fn(({ teamId, messageId, filename }) => {
      return `attachments/${teamId}/${messageId}/${filename}`;
    }),
    buildAudioKey: vi.fn(({ teamId, messageId, filename }) => {
      return `audio/${teamId}/${messageId}/${filename}`;
    }),
  };
}

function documentDeps() {
  return {
    upload: vi.fn().mockResolvedValue(undefined),
    enqueueExtract: vi.fn().mockResolvedValue(undefined),
  };
}

describe('email dispatcher', () => {
  let pg: PGlite;
  let db: ReturnType<typeof drizzle>;

  beforeEach(async () => {
    pg = new PGlite();
    await applyDbMigrations(pg);
    db = drizzle(pg);

    await db.insert(teams).values({
      id: TEAM_ID,
      slug: 'team-a',
      name: 'Team A',
      inboundEmail: 'team-a@inbound.test',
      inboundSenderWhitelistEnabled: false,
    });
    await db.insert(users).values({ id: USER_ID, email: 'member@example.com' });
    await db.insert(teamMembers).values({
      teamId: TEAM_ID,
      userId: USER_ID,
      role: 'owner',
    });
  });

  afterEach(async () => {
    await pg.close();
  });

  it('creates a team-scoped email raw event with sender metadata and text queues', async () => {
    const queues = textQueueDeps();

    await expect(
      handleInbound(
        { db: db as never, inboundDomain: 'inbound.test', ...queues },
        inboundPayload('vendor-note'),
      ),
    ).resolves.toMatchObject({ ok: true, inserted: 1 });

    const [row] = await db.select().from(rawEvents).where(eq(rawEvents.teamId, TEAM_ID));
    expect(row).toMatchObject({
      source: 'email',
      teamId: TEAM_ID,
      authorUserId: null,
      contentText: 'Please review this.',
      visibility: 'team',
    });
    expect(row?.sourceMetadata).toMatchObject({
      subject: 'Vendor note',
      from: { email: 'vendor@example.net', name: 'Vendor' },
      to: [{ email: 'team-a@inbound.test', name: 'Team A' }],
      message_id: 'vendor-note@example.net',
      auth_verdict: 'absent',
      sender_unverified: true,
      source_snapshot_kind: 'resend_inbound_email',
      source_snapshot_version: 'email-source-snapshot-2026-07',
    });
    const metadata = row?.sourceMetadata as Record<string, unknown>;
    const sourcePayloadRef = metadata.source_payload_ref;
    const payloadDigest = metadata.payload_digest;
    expect(typeof sourcePayloadRef).toBe('string');
    expect(typeof payloadDigest).toBe('string');
    if (typeof sourcePayloadRef !== 'string' || typeof payloadDigest !== 'string') {
      throw new Error('expected email replay metadata');
    }
    expect(sourcePayloadRef).toMatch(/^inline:\/\/timeline\/email\/[0-9a-f]{64}$/);
    expect(payloadDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(metadata.source_snapshot).toMatchObject({
      provider: 'resend',
      source: 'email',
      message_id: 'vendor-note@example.net',
      subject: 'Vendor note',
      content_text: 'Please review this.',
      raw_resend: {
        providerId: 'resend-vendor-note',
        subject: 'Vendor note',
      },
    });
    const [evidence] = await db
      .select()
      .from(reconciliationEvidence)
      .where(
        eq(reconciliationEvidence.rawEventId, row?.id ?? '00000000-0000-0000-0000-000000000000'),
      );
    expect(evidence).toMatchObject({
      source: 'email',
      provider: 'email',
      externalObjectId: 'vendor-note@example.net',
      eventType: 'email.received',
      sourcePayloadRef,
      payloadDigest,
      replayState: 'full',
      visibility: 'team',
    });
    expect(queues.extract.enqueueExtract).toHaveBeenCalledWith({
      rawEventId: row?.id,
      teamId: TEAM_ID,
    });
    expect(queues.embed.enqueueEmbed).toHaveBeenCalledWith({
      rawEventId: row?.id,
      teamId: TEAM_ID,
    });
    expect(queues.suggestions.enqueueSuggestion).toHaveBeenCalledWith({
      rawEventId: row?.id,
      teamId: TEAM_ID,
      awaitExtraction: true,
    });
  });

  it('stores forwarded chains as structured metadata and extraction-visible text', async () => {
    const queues = textQueueDeps();
    const payload = inboundPayload('forwarded-chain');
    payload.subject = 'Fwd: Launch checklist';

    payload.text = [
      'Team, see the customer thread below.',
      '',
      '---------- Forwarded message ---------',
      'from: Ada Lovelace <ada@example.com>',
      'Date: Wed, Jun 17, 2026 at 2:15 PM',
      'subject: Re: Launch checklist',
      'to: Taylor <taylor@team.example>',
      '',
      'The launch checklist is approved.',
      '',
      '---------- Forwarded message ---------',
      'from: Grace Hopper <grace@example.com>',
      'Date: Wed, Jun 17, 2026 at 1:03 PM',
      'subject: Launch checklist',
      'to: Ada <ada@example.com>',
      '',
      'Please confirm the rollout window.',
    ].join('\n');

    await expect(
      handleInbound({ db: db as never, inboundDomain: 'inbound.test', ...queues }, payload),
    ).resolves.toMatchObject({ ok: true, inserted: 1 });

    const [row] = await db.select().from(rawEvents).where(eq(rawEvents.teamId, TEAM_ID));
    expect(row?.contentText).toContain('Team, see the customer thread below.');
    expect(row?.contentText).toContain('From: Ada Lovelace <ada@example.com>');
    expect(row?.contentText).toContain('The launch checklist is approved.');
    expect(row?.contentText).toContain('Please confirm the rollout window.');
    expect(row?.sourceMetadata).toMatchObject({
      forwarded_from: { email: 'ada@example.com', name: 'Ada Lovelace' },
      forwarded_chain: [
        expect.objectContaining({
          from: { email: 'ada@example.com', name: 'Ada Lovelace' },
          subject: 'Re: Launch checklist',
          body: 'The launch checklist is approved.',
        }),
        expect.objectContaining({
          from: { email: 'grace@example.com', name: 'Grace Hopper' },
          subject: 'Launch checklist',
          body: 'Please confirm the rollout window.',
        }),
      ],
    });
  });

  it('defaults to current members, follows membership and email changes, and isolates teams', async () => {
    await db.insert(teams).values({
      id: OTHER_TEAM_ID,
      slug: 'team-b',
      name: 'Team B',
      inboundEmail: 'team-b@inbound.test',
    });
    const [team] = await db.select().from(teams).where(eq(teams.id, OTHER_TEAM_ID));
    expect(team?.inboundSenderWhitelistEnabled).toBe(true);
    const queues = textQueueDeps();
    const send = (id: string, email: string) =>
      handleInbound(
        { db: db as never, inboundDomain: 'inbound.test', ...queues },
        {
          ...inboundPayload(id),
          toAddresses: [{ email: 'team-b@inbound.test', name: '' }],
          from: email,
          fromAddress: { email, name: '' },
        },
      );
    await expect(send('other-team-member', 'member@example.com')).resolves.toMatchObject({
      reason: 'blocked_sender',
    });
    await db.insert(teamMembers).values({ teamId: OTHER_TEAM_ID, userId: USER_ID, role: 'owner' });
    await expect(send('joined-member', 'MEMBER@example.com')).resolves.toMatchObject({
      inserted: 1,
    });
    await db.update(users).set({ email: 'new@example.com' }).where(eq(users.id, USER_ID));
    await expect(send('old-email', 'member@example.com')).resolves.toMatchObject({
      reason: 'blocked_sender',
    });
    await expect(send('new-email', 'new@example.com')).resolves.toMatchObject({ inserted: 1 });
    await db
      .update(teamMembers)
      .set({ removedAt: new Date() })
      .where(eq(teamMembers.teamId, OTHER_TEAM_ID));
    await expect(send('removed-member', 'new@example.com')).resolves.toMatchObject({
      reason: 'blocked_sender',
    });
  });

  it('blocks failed authentication even for an explicitly allowed sender', async () => {
    await db
      .update(teams)
      .set({ inboundSenderWhitelistEnabled: true, inboundSenderWhitelist: ['vendor@example.net'] })
      .where(eq(teams.id, TEAM_ID));
    const queues = textQueueDeps();
    await expect(
      handleInbound(
        { db: db as never, inboundDomain: 'inbound.test', ...queues },
        {
          ...inboundPayload('spoofed-allowlisted'),
          authentication: { spf: 'pass', dkim: 'pass', dmarc: 'fail' },
        },
      ),
    ).resolves.toMatchObject({ reason: 'blocked_sender', inserted: 0 });
    expect(await db.select().from(rawEvents)).toHaveLength(0);
    expect(queues.extract.enqueueExtract).not.toHaveBeenCalled();
  });

  it('allows whitelisted senders case-insensitively when the whitelist is enabled', async () => {
    await db
      .update(teams)
      .set({
        inboundSenderWhitelistEnabled: true,
        inboundSenderWhitelist: ['Vendor@Example.NET'],
      })
      .where(eq(teams.id, TEAM_ID));
    const queues = textQueueDeps();

    await expect(
      handleInbound(
        { db: db as never, inboundDomain: 'inbound.test', ...queues },
        inboundPayload('whitelisted-vendor'),
      ),
    ).resolves.toMatchObject({ ok: true, inserted: 1 });

    const rows = await db.select().from(rawEvents).where(eq(rawEvents.teamId, TEAM_ID));
    expect(rows).toHaveLength(1);
    expect(queues.extract.enqueueExtract).toHaveBeenCalledOnce();
  });

  it('blocks non-whitelisted senders before raw events or agent work', async () => {
    await db
      .update(teams)
      .set({
        inboundSenderWhitelistEnabled: true,
        inboundSenderWhitelist: ['member@example.com'],
      })
      .where(eq(teams.id, TEAM_ID));
    const queues = textQueueDeps();

    await expect(
      handleInbound(
        { db: db as never, inboundDomain: 'inbound.test', ...queues },
        inboundPayload('blocked-vendor'),
      ),
    ).resolves.toMatchObject({ ok: false, inserted: 0, reason: 'blocked_sender' });

    const rows = await db.select().from(rawEvents);
    expect(rows).toHaveLength(0);
    expect(queues.extract.enqueueExtract).not.toHaveBeenCalled();
    expect(queues.embed.enqueueEmbed).not.toHaveBeenCalled();
    expect(queues.suggestions.enqueueSuggestion).not.toHaveBeenCalled();
  });

  it('applies sender whitelist independently for multi-team CC ingest', async () => {
    await db.insert(teams).values({
      id: OTHER_TEAM_ID,
      slug: 'team-b',
      name: 'Team B',
      inboundEmail: 'team-b@inbound.test',
      inboundSenderWhitelistEnabled: true,
      inboundSenderWhitelist: ['partner@example.net'],
    });
    await db.insert(teamMembers).values({
      teamId: OTHER_TEAM_ID,
      userId: USER_ID,
      role: 'owner',
    });
    await db
      .update(teams)
      .set({
        inboundSenderWhitelistEnabled: true,
        inboundSenderWhitelist: ['vendor@example.net'],
      })
      .where(eq(teams.id, TEAM_ID));
    const payload = inboundPayload('cc-two-teams');

    payload.ccAddresses = [{ email: 'team-b@inbound.test', name: 'Team B' }];
    const queues = textQueueDeps();

    await expect(
      handleInbound({ db: db as never, inboundDomain: 'inbound.test', ...queues }, payload),
    ).resolves.toMatchObject({ ok: true, inserted: 1 });

    const rows = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.teamId).toBe(TEAM_ID);
    expect(queues.extract.enqueueExtract).toHaveBeenCalledOnce();
  });

  it('attributes verified member senders and honors private email defaults', async () => {
    await db.insert(teamVisibilityDefaults).values({
      teamId: TEAM_ID,
      source: 'email',
      visibility: 'private',
      sourceOwnerUserId: USER_ID,
    });
    const payload = inboundPayload('member-note');
    payload.from = 'member@example.com';
    payload.fromName = 'Timeline Member';
    payload.fromAddress = {
      email: 'member@example.com',
      name: 'Timeline Member',
    };
    payload.authentication = { spf: 'pass', dkim: 'fail', dmarc: 'pass' };

    await expect(
      handleInbound({ db: db as never, inboundDomain: 'inbound.test' }, payload),
    ).resolves.toMatchObject({ ok: true, inserted: 1 });

    const [row] = await db.select().from(rawEvents).where(eq(rawEvents.teamId, TEAM_ID));
    expect(row).toMatchObject({
      authorUserId: USER_ID,
      visibility: 'private',
      visibilityOwnerUserId: USER_ID,
    });
    expect(row?.sourceMetadata).toMatchObject({ auth_verdict: 'pass' });
    expect(row?.sourceMetadata).not.toMatchObject({ sender_unverified: true });
  });

  it('treats spoofed member senders as unverified team-visible events', async () => {
    await db.insert(teamVisibilityDefaults).values({
      teamId: TEAM_ID,
      source: 'email',
      visibility: 'private',
      sourceOwnerUserId: USER_ID,
    });
    const payload = inboundPayload('spoofed-member');
    payload.from = 'member@example.com';
    payload.fromName = 'Timeline Member';
    payload.fromAddress = {
      email: 'member@example.com',
      name: 'Timeline Member',
    };
    payload.authentication = { spf: 'fail', dkim: 'fail', dmarc: 'fail' };
    payload.headers.push({
      name: 'Authentication-Results',
      value: 'attacker; spf=pass; dkim=pass',
    });

    await expect(
      handleInbound({ db: db as never, inboundDomain: 'inbound.test' }, payload),
    ).resolves.toMatchObject({ ok: true, inserted: 1 });

    const [row] = await db.select().from(rawEvents).where(eq(rawEvents.teamId, TEAM_ID));
    expect(row).toMatchObject({
      authorUserId: null,
      visibility: 'team',
      visibilityOwnerUserId: null,
    });
    expect(row?.sourceMetadata).toMatchObject({
      auth_verdict: 'fail',
      sender_unverified: true,
    });
  });

  it('deduplicates duplicate deliveries and re-attempts text queues for recovery', async () => {
    const queues = textQueueDeps();
    const payload = inboundPayload('duplicate-note');

    await handleInbound({ db: db as never, inboundDomain: 'inbound.test', ...queues }, payload);
    await handleInbound({ db: db as never, inboundDomain: 'inbound.test', ...queues }, payload);

    const rows = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(rows).toHaveLength(1);
    expect(queues.extract.enqueueExtract).toHaveBeenCalledTimes(2);
    expect(queues.embed.enqueueEmbed).toHaveBeenCalledTimes(2);
    expect(queues.suggestions.enqueueSuggestion).toHaveBeenCalledTimes(2);
    expect(queues.suggestions.enqueueSuggestion).toHaveBeenLastCalledWith({
      rawEventId: rows[0]?.id,
      teamId: TEAM_ID,
      awaitExtraction: true,
    });
  });

  it('records non-audio attachment metadata without direct suggestions when no text exists', async () => {
    const queues = textQueueDeps();
    const attachments = attachmentDeps();
    const payload = inboundPayload('attachment-only');
    payload.text = '';
    payload.attachments = [attachment('proposal.pdf', 'application/pdf', '%PDF-1.7')];

    await expect(
      handleInbound(
        { db: db as never, inboundDomain: 'inbound.test', attachments, ...queues },
        payload,
      ),
    ).resolves.toMatchObject({ ok: true, inserted: 1 });

    expect(attachments.uploadAttachment).toHaveBeenCalledOnce();
    expect(queues.suggestions.enqueueSuggestion).not.toHaveBeenCalled();
    const [row] = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(row?.sourceMetadata).toMatchObject({
      attachments: [
        expect.objectContaining({
          filename: 'proposal.pdf',
          content_type: 'application/pdf',
          bucket: 'attachments',
        }),
      ],
    });
  });

  it('promotes non-audio attachments into captured documents and extraction work', async () => {
    const queues = textQueueDeps();
    const attachments = attachmentDeps();
    const document = documentDeps();
    const payload = inboundPayload('customer-doc');
    payload.text = 'Customer forwarded the signed rollout plan.';
    payload.attachments = [attachment('rollout-plan.pdf', 'application/pdf', '%PDF-1.7')];

    await expect(
      handleInbound(
        {
          db: db as never,
          inboundDomain: 'inbound.test',
          attachments,
          documents: document,
          ...queues,
        },
        payload,
      ),
    ).resolves.toMatchObject({ ok: true, inserted: 1 });

    const [parent] = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(parent?.contentText).toBe('Customer forwarded the signed rollout plan.');
    const [captured] = await db.select().from(documents).where(eq(documents.teamId, TEAM_ID));
    expect(captured).toMatchObject({
      fileKind: 'captured',
      name: 'rollout-plan.pdf',
      ownerUserId: null,
      visibility: 'team',
      sourceRawEventId: parent?.id,
    });
    expect(captured?.metadata).toMatchObject({
      source: 'email',
      email_message_id: 'customer-doc@example.net',
      parent_raw_event_id: parent?.id,
    });
    const [version] = await db
      .select()
      .from(documentVersions)
      .where(
        eq(documentVersions.documentId, captured?.id ?? '00000000-0000-0000-0000-000000000000'),
      );
    expect(version).toMatchObject({
      teamId: TEAM_ID,
      documentId: captured?.id,
      version: 1,
      contentType: 'application/pdf',
      sourceEventId: parent?.id,
      processingStatus: 'pending',
    });
    expect(document.upload).toHaveBeenCalledWith({
      key: version?.objectKey,
      body: Buffer.from('%PDF-1.7'),
      contentType: 'application/pdf',
    });
    expect(document.enqueueExtract).toHaveBeenCalledWith({
      documentVersionId: version?.id,
      teamId: TEAM_ID,
    });
    expect(parent?.sourceMetadata).toMatchObject({
      attachments: [
        expect.objectContaining({
          filename: 'rollout-plan.pdf',
          bucket: 'attachments',
          document_id: captured?.id,
          document_version_id: version?.id,
        }),
      ],
    });
    expect(queues.extract.enqueueExtract).toHaveBeenCalledWith({
      rawEventId: parent?.id,
      teamId: TEAM_ID,
    });
    expect(queues.suggestions.enqueueSuggestion).toHaveBeenCalledWith({
      rawEventId: parent?.id,
      teamId: TEAM_ID,
      awaitExtraction: true,
    });
  });

  it('skips document extraction when inbound-email admission fails', async () => {
    const billing = createBillingScope({
      db: db as never,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await billing.settle({
      operationId: 'fill-email',
      meterId: 'email_units',
      nativeUnits: 500,
      customerChargeCents: 0,
    });
    const queues = textQueueDeps();
    const attachments = attachmentDeps();
    const document = documentDeps();
    const payload = inboundPayload('over-cap-doc');
    payload.attachments = [attachment('rollout-plan.pdf', 'application/pdf', '%PDF-1.7')];

    await expect(
      handleInbound(
        {
          db: db as never,
          inboundDomain: 'inbound.test',
          attachments,
          documents: document,
          ...queues,
        },
        payload,
      ),
    ).resolves.toMatchObject({ ok: true, inserted: 1 });

    expect(document.enqueueExtract).not.toHaveBeenCalled();
    expect(document.upload).not.toHaveBeenCalled();
    const captured = await db.select().from(documents).where(eq(documents.teamId, TEAM_ID));
    expect(captured).toHaveLength(0);
    expect(queues.extract.enqueueExtract).not.toHaveBeenCalled();
    expect(queues.embed.enqueueEmbed).not.toHaveBeenCalled();
    const [parent] = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(parent?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: true });
  });

  it('flushes deferred inbound-email enrichment after billing is lifted', async () => {
    await insertRestrictedFreeBillingAccount({ db: db as never, teamId: TEAM_ID });
    const queues = textQueueDeps();
    const payload = inboundPayload('deferred-flush');
    await expect(
      handleInbound({ db: db as never, inboundDomain: 'inbound.test', ...queues }, payload),
    ).resolves.toMatchObject({ ok: true, inserted: 1 });
    expect(queues.extract.enqueueExtract).not.toHaveBeenCalled();

    await pg.exec(`
      UPDATE team_billing_accounts
      SET billing_state = 'free', spend_cap_cents = 0
      WHERE team_id = '${TEAM_ID}';
    `);
    const flushed = await flushDeferredEmailEnrichment(db as never, 50, {
      enqueueExtract: queues.extract.enqueueExtract,
      enqueueEmbed: queues.embed.enqueueEmbed,
      enqueueSuggestion: queues.suggestions.enqueueSuggestion,
    });
    expect(flushed).toBe(1);
    expect(queues.extract.enqueueExtract).toHaveBeenCalledOnce();
    expect(queues.embed.enqueueEmbed).toHaveBeenCalledOnce();
    expect(queues.suggestions.enqueueSuggestion).toHaveBeenCalledOnce();
    const [parent] = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(parent?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: false });
  });

  it('keeps inbound-email enrichment deferred while AI usage is paused, then releases it', async () => {
    await insertRestrictedFreeBillingAccount({ db: db as never, teamId: TEAM_ID });
    const queues = textQueueDeps();
    await handleInbound(
      { db: db as never, inboundDomain: 'inbound.test', ...queues },
      inboundPayload('deferred-usage-paused'),
    );
    // The account is in good standing again, but Free Included usage is spent:
    // the email unit would be admitted while every AI job is refused.
    await pg.exec(`
      UPDATE team_billing_accounts
      SET billing_state = 'free', spend_cap_cents = 0
      WHERE team_id = '${TEAM_ID}';
    `);
    await createBillingScope({
      db: db as never,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    }).settle({
      operationId: 'op-ai-spent',
      meterId: 'ai',
      nativeUnits: 10_000,
      customerChargeCents: 10_000,
    });
    const io = {
      enqueueExtract: queues.extract.enqueueExtract,
      enqueueEmbed: queues.embed.enqueueEmbed,
      enqueueSuggestion: queues.suggestions.enqueueSuggestion,
    };

    expect(await flushDeferredEmailEnrichment(db as never, 50, io)).toBe(0);
    expect(queues.extract.enqueueExtract).not.toHaveBeenCalled();
    const [waiting] = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(waiting?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: true });

    await pg.exec(`DELETE FROM billing_usage_counters WHERE team_id = '${TEAM_ID}';`);
    expect(await flushDeferredEmailEnrichment(db as never, 50, io)).toBe(1);
    expect(queues.extract.enqueueExtract).toHaveBeenCalledOnce();
  });

  it('keeps inbound-email enrichment deferred when enqueue fails', async () => {
    await insertRestrictedFreeBillingAccount({ db: db as never, teamId: TEAM_ID });
    const queues = textQueueDeps();
    const payload = inboundPayload('deferred-enqueue-fail');
    await expect(
      handleInbound({ db: db as never, inboundDomain: 'inbound.test', ...queues }, payload),
    ).resolves.toMatchObject({ ok: true, inserted: 1 });
    await pg.exec(`
      UPDATE team_billing_accounts
      SET billing_state = 'free', spend_cap_cents = 0
      WHERE team_id = '${TEAM_ID}';
    `);
    queues.embed.enqueueEmbed.mockRejectedValueOnce(new Error('redis down'));
    const flushed = await flushDeferredEmailEnrichment(db as never, 50, {
      enqueueExtract: queues.extract.enqueueExtract,
      enqueueEmbed: queues.embed.enqueueEmbed,
      enqueueSuggestion: queues.suggestions.enqueueSuggestion,
    });
    expect(flushed).toBe(0);
    const [kept] = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(kept?.sourceMetadata).toMatchObject({
      billing_enrichment_deferred: true,
      embedding_error: 'enqueue failed: redis down',
    });
    const retried = await flushDeferredEmailEnrichment(db as never, 50, {
      enqueueExtract: queues.extract.enqueueExtract,
      enqueueEmbed: queues.embed.enqueueEmbed,
      enqueueSuggestion: queues.suggestions.enqueueSuggestion,
    });
    expect(retried).toBe(1);
    const [cleared] = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(cleared?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: false });
  });

  it('keeps inbound-email enrichment deferred when an attachment read fails', async () => {
    await insertRestrictedFreeBillingAccount({ db: db as never, teamId: TEAM_ID });
    const queues = textQueueDeps();
    const attachments = attachmentDeps();
    const documents = documentDeps();
    const payload = inboundPayload('deferred-attachment-read');
    payload.attachments = [attachment('notes.pdf', 'application/pdf', '%PDF-1.7')];
    await expect(
      handleInbound(
        { db: db as never, inboundDomain: 'inbound.test', attachments, ...queues },
        payload,
      ),
    ).resolves.toMatchObject({ ok: true, inserted: 1 });
    await pg.exec(`
      UPDATE team_billing_accounts
      SET billing_state = 'free', spend_cap_cents = 0
      WHERE team_id = '${TEAM_ID}';
    `);
    const readAttachment = vi
      .fn<(input: { key: string }) => Promise<Buffer>>()
      .mockRejectedValueOnce(new Error('s3 timeout'));
    const flushed = await flushDeferredEmailEnrichment(db as never, 50, {
      enqueueExtract: queues.extract.enqueueExtract,
      enqueueEmbed: queues.embed.enqueueEmbed,
      enqueueSuggestion: queues.suggestions.enqueueSuggestion,
      documents,
      readAttachment,
    });
    expect(flushed).toBe(0);
    expect(documents.upload).not.toHaveBeenCalled();
    const [kept] = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(kept?.sourceMetadata).toMatchObject({
      billing_enrichment_deferred: true,
      attachments: [expect.objectContaining({ filename: 'notes.pdf' })],
    });
    const keptAttachments = (kept?.sourceMetadata as { attachments?: { document_id?: string }[] })
      .attachments;
    expect(keptAttachments?.[0]?.document_id).toBeUndefined();

    readAttachment.mockResolvedValueOnce(Buffer.from('%PDF-1.7'));
    const retried = await flushDeferredEmailEnrichment(db as never, 50, {
      enqueueExtract: queues.extract.enqueueExtract,
      enqueueEmbed: queues.embed.enqueueEmbed,
      enqueueSuggestion: queues.suggestions.enqueueSuggestion,
      documents,
      readAttachment,
    });
    expect(retried).toBe(1);
    expect(documents.upload).toHaveBeenCalledOnce();
    const [cleared] = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(cleared?.sourceMetadata).toMatchObject({
      billing_enrichment_deferred: false,
      attachments: [expect.objectContaining({ filename: 'notes.pdf' })],
    });
    const clearedAttachments = (
      cleared?.sourceMetadata as { attachments?: { document_id?: string }[] }
    ).attachments;
    expect(typeof clearedAttachments?.[0]?.document_id).toBe('string');
  });

  it('keeps inbound-email enrichment deferred when attachment capture fails', async () => {
    await insertRestrictedFreeBillingAccount({ db: db as never, teamId: TEAM_ID });
    const queues = textQueueDeps();
    const attachments = attachmentDeps();
    const documents = documentDeps();
    documents.upload.mockRejectedValueOnce(new Error('s3 put failed'));
    const payload = inboundPayload('deferred-attachment-create');
    payload.attachments = [attachment('notes.pdf', 'application/pdf', '%PDF-1.7')];
    await handleInbound(
      { db: db as never, inboundDomain: 'inbound.test', attachments, ...queues },
      payload,
    );
    await pg.exec(`
      UPDATE team_billing_accounts
      SET billing_state = 'free', spend_cap_cents = 0
      WHERE team_id = '${TEAM_ID}';
    `);
    const readAttachment = vi.fn().mockResolvedValue(Buffer.from('%PDF-1.7'));
    const flushed = await flushDeferredEmailEnrichment(db as never, 50, {
      enqueueExtract: queues.extract.enqueueExtract,
      enqueueEmbed: queues.embed.enqueueEmbed,
      enqueueSuggestion: queues.suggestions.enqueueSuggestion,
      documents,
      readAttachment,
    });
    expect(flushed).toBe(0);
    expect(documents.upload).toHaveBeenCalledOnce();
    expect(documents.enqueueExtract).not.toHaveBeenCalled();
    const [kept] = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(kept?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: true });
    const retried = await flushDeferredEmailEnrichment(db as never, 50, {
      enqueueExtract: queues.extract.enqueueExtract,
      enqueueEmbed: queues.embed.enqueueEmbed,
      enqueueSuggestion: queues.suggestions.enqueueSuggestion,
      documents,
      readAttachment,
    });
    expect(retried).toBe(1);
    expect(documents.upload).toHaveBeenCalledTimes(2);
    expect(documents.enqueueExtract).toHaveBeenCalledOnce();
    const [cleared] = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(cleared?.sourceMetadata).toMatchObject({
      billing_enrichment_deferred: false,
      attachments: [expect.objectContaining({ filename: 'notes.pdf' })],
    });
    const clearedAttachments = (
      cleared?.sourceMetadata as { attachments?: { document_id?: string }[] }
    ).attachments;
    expect(typeof clearedAttachments?.[0]?.document_id).toBe('string');
  });

  it('keeps the deferred marker until every attachment is stored and linked', async () => {
    await insertRestrictedFreeBillingAccount({ db: db as never, teamId: TEAM_ID });
    const queues = textQueueDeps();
    const attachments = attachmentDeps();
    const documents = documentDeps();
    const payload = inboundPayload('deferred-partial-attachments');
    payload.attachments = [
      attachment('a.pdf', 'application/pdf', '%PDF-a'),
      attachment('b.pdf', 'application/pdf', '%PDF-b'),
    ];
    await handleInbound(
      { db: db as never, inboundDomain: 'inbound.test', attachments, ...queues },
      payload,
    );
    await pg.exec(`
      UPDATE team_billing_accounts
      SET billing_state = 'free', spend_cap_cents = 0
      WHERE team_id = '${TEAM_ID}';
    `);
    let failB = true;
    const readAttachment = vi.fn(({ key }: { key: string }) => {
      if (failB && key.endsWith('b.pdf')) return Promise.reject(new Error('s3 timeout'));
      return Promise.resolve(Buffer.from(key.endsWith('b.pdf') ? '%PDF-b' : '%PDF-a'));
    });
    const io = {
      enqueueExtract: queues.extract.enqueueExtract,
      enqueueEmbed: queues.embed.enqueueEmbed,
      enqueueSuggestion: queues.suggestions.enqueueSuggestion,
      documents,
      readAttachment,
    };
    expect(await flushDeferredEmailEnrichment(db as never, 50, io)).toBe(0);
    const [kept] = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    const keptAttachments = (
      kept?.sourceMetadata as { attachments?: { filename?: string; document_id?: string }[] }
    ).attachments;
    expect(kept?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: true });
    expect(typeof keptAttachments?.find((item) => item.filename === 'a.pdf')?.document_id).toBe(
      'string',
    );
    expect(keptAttachments?.find((item) => item.filename === 'b.pdf')?.document_id).toBeUndefined();
    expect(documents.upload).toHaveBeenCalledOnce();

    failB = false;
    expect(await flushDeferredEmailEnrichment(db as never, 50, io)).toBe(1);
    const [cleared] = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    const clearedAttachments = (
      cleared?.sourceMetadata as { attachments?: { filename?: string; document_id?: string }[] }
    ).attachments;
    expect(cleared?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: false });
    expect(typeof clearedAttachments?.find((item) => item.filename === 'a.pdf')?.document_id).toBe(
      'string',
    );
    expect(typeof clearedAttachments?.find((item) => item.filename === 'b.pdf')?.document_id).toBe(
      'string',
    );
    expect(documents.upload).toHaveBeenCalledTimes(2);
    expect(documents.enqueueExtract).toHaveBeenCalledTimes(2);
  });

  it('retries document extract enqueue without clearing the deferred marker', async () => {
    await insertRestrictedFreeBillingAccount({ db: db as never, teamId: TEAM_ID });
    const queues = textQueueDeps();
    const attachments = attachmentDeps();
    const documents = documentDeps();
    documents.enqueueExtract.mockRejectedValueOnce(new Error('redis down'));
    const payload = inboundPayload('deferred-extract-enqueue');
    payload.attachments = [attachment('notes.pdf', 'application/pdf', '%PDF-1.7')];
    await handleInbound(
      { db: db as never, inboundDomain: 'inbound.test', attachments, ...queues },
      payload,
    );
    await pg.exec(`
      UPDATE team_billing_accounts
      SET billing_state = 'free', spend_cap_cents = 0
      WHERE team_id = '${TEAM_ID}';
    `);
    const readAttachment = vi.fn().mockResolvedValue(Buffer.from('%PDF-1.7'));
    const io = {
      enqueueExtract: queues.extract.enqueueExtract,
      enqueueEmbed: queues.embed.enqueueEmbed,
      enqueueSuggestion: queues.suggestions.enqueueSuggestion,
      documents,
      readAttachment,
    };
    expect(await flushDeferredEmailEnrichment(db as never, 50, io)).toBe(0);
    const [kept] = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(kept?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: true });
    expect(documents.upload).toHaveBeenCalledOnce();
    expect(documents.enqueueExtract).toHaveBeenCalledOnce();

    expect(await flushDeferredEmailEnrichment(db as never, 50, io)).toBe(1);
    const [cleared] = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(cleared?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: false });
    expect(documents.upload).toHaveBeenCalledOnce();
    expect(documents.enqueueExtract).toHaveBeenCalledTimes(2);
  });

  it('keeps the deferred marker when the parent attachment link fails', async () => {
    await insertRestrictedFreeBillingAccount({ db: db as never, teamId: TEAM_ID });
    const queues = textQueueDeps();
    const attachments = attachmentDeps();
    const documents = documentDeps();
    const payload = inboundPayload('deferred-link-patch');
    payload.attachments = [attachment('notes.pdf', 'application/pdf', '%PDF-1.7')];
    await handleInbound(
      { db: db as never, inboundDomain: 'inbound.test', attachments, ...queues },
      payload,
    );
    await pg.exec(`
      UPDATE team_billing_accounts
      SET billing_state = 'free', spend_cap_cents = 0
      WHERE team_id = '${TEAM_ID}';
      CREATE OR REPLACE FUNCTION reject_email_attachment_document_link()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.source_metadata ? 'attachments'
           AND EXISTS (
             SELECT 1
             FROM jsonb_array_elements(COALESCE(NEW.source_metadata->'attachments', '[]'::jsonb)) AS item
             WHERE item ? 'document_id'
           )
           AND NOT EXISTS (
             SELECT 1
             FROM jsonb_array_elements(COALESCE(OLD.source_metadata->'attachments', '[]'::jsonb)) AS item
             WHERE item ? 'document_id'
           )
        THEN
          RAISE EXCEPTION 'attachment link patch refused';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER reject_email_attachment_document_link
      BEFORE UPDATE ON raw_events
      FOR EACH ROW EXECUTE FUNCTION reject_email_attachment_document_link();
    `);
    const readAttachment = vi.fn().mockResolvedValue(Buffer.from('%PDF-1.7'));
    const io = {
      enqueueExtract: queues.extract.enqueueExtract,
      enqueueEmbed: queues.embed.enqueueEmbed,
      enqueueSuggestion: queues.suggestions.enqueueSuggestion,
      documents,
      readAttachment,
    };
    expect(await flushDeferredEmailEnrichment(db as never, 50, io)).toBe(0);
    const [kept] = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(kept?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: true });
    const keptAttachments = (kept?.sourceMetadata as { attachments?: { document_id?: string }[] })
      .attachments;
    expect(keptAttachments?.[0]?.document_id).toBeUndefined();
    expect(documents.upload).toHaveBeenCalledOnce();
    expect(documents.enqueueExtract).toHaveBeenCalledOnce();

    await pg.exec('DROP TRIGGER reject_email_attachment_document_link ON raw_events');
    expect(await flushDeferredEmailEnrichment(db as never, 50, io)).toBe(1);
    const [cleared] = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(cleared?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: false });
    const clearedAttachments = (
      cleared?.sourceMetadata as { attachments?: { document_id?: string }[] }
    ).attachments;
    expect(typeof clearedAttachments?.[0]?.document_id).toBe('string');
    expect(documents.upload).toHaveBeenCalledOnce();
    expect(documents.enqueueExtract).toHaveBeenCalledOnce();
  });

  it('refuses a captured email attachment when the document cap is reached', async () => {
    await pg.exec(`
      INSERT INTO documents (team_id, name)
      SELECT '${TEAM_ID}', 'cap-' || g FROM generate_series(1, ${FREE_DOCUMENT_CAP}) AS g;
    `);
    const queues = textQueueDeps();
    const attachments = attachmentDeps();
    const document = documentDeps();
    const payload = inboundPayload('over-doc-cap');
    payload.attachments = [attachment('rollout-plan.pdf', 'application/pdf', '%PDF-1.7')];

    await expect(
      handleInbound(
        {
          db: db as never,
          inboundDomain: 'inbound.test',
          attachments,
          documents: document,
          ...queues,
        },
        payload,
      ),
    ).resolves.toMatchObject({ ok: true, inserted: 1 });

    expect(document.upload).not.toHaveBeenCalled();
    expect(document.enqueueExtract).not.toHaveBeenCalled();
    const captured = await db.select().from(documents).where(eq(documents.teamId, TEAM_ID));
    expect(captured).toHaveLength(FREE_DOCUMENT_CAP);
    const [parent] = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(parent?.sourceMetadata).toMatchObject({
      attachments: [
        expect.objectContaining({ filename: 'rollout-plan.pdf', document_failed: true }),
      ],
    });
  });

  it('repairs missing captured documents on duplicate email delivery replay', async () => {
    const queues = textQueueDeps();
    const attachments = attachmentDeps();
    const document = documentDeps();
    const payload = inboundPayload('customer-doc-replay');
    payload.text = 'Customer forwarded the implementation notes.';
    payload.attachments = [attachment('implementation-notes.pdf', 'application/pdf', '%PDF-1.7')];

    await handleInbound(
      { db: db as never, inboundDomain: 'inbound.test', attachments, ...queues },
      payload,
    );
    await expect(
      handleInbound(
        {
          db: db as never,
          inboundDomain: 'inbound.test',
          attachments,
          documents: document,
          ...queues,
        },
        payload,
      ),
    ).resolves.toMatchObject({ ok: true, inserted: 0 });

    const parentRows = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(parentRows).toHaveLength(1);
    const [parent] = parentRows;
    const capturedRows = await db.select().from(documents).where(eq(documents.teamId, TEAM_ID));
    expect(capturedRows).toHaveLength(1);
    const [captured] = capturedRows;
    const [version] = await db
      .select()
      .from(documentVersions)
      .where(
        eq(documentVersions.documentId, captured?.id ?? '00000000-0000-0000-0000-000000000000'),
      );
    expect(captured).toMatchObject({
      fileKind: 'captured',
      name: 'implementation-notes.pdf',
      sourceRawEventId: parent?.id,
    });
    expect(version?.sourceEventId).toBe(parent?.id);
    expect(document.enqueueExtract).toHaveBeenCalledWith({
      documentVersionId: version?.id,
      teamId: TEAM_ID,
    });
    expect(parent?.sourceMetadata).toMatchObject({
      attachments: [
        expect.objectContaining({
          filename: 'implementation-notes.pdf',
          document_id: captured?.id,
          document_version_id: version?.id,
        }),
      ],
    });
  });

  it('promotes audio attachments to child raw events and transcription work', async () => {
    const queues = textQueueDeps();
    const attachments = attachmentDeps();
    const payload = inboundPayload('audio-note');
    payload.text = 'Voice memo context';
    payload.attachments = [attachment('memo.m4a', 'audio/mp4', 'audio-bytes')];

    await expect(
      handleInbound(
        { db: db as never, inboundDomain: 'inbound.test', attachments, ...queues },
        payload,
      ),
    ).resolves.toMatchObject({ ok: true, inserted: 1 });

    expect(attachments.uploadAudio).toHaveBeenCalledOnce();
    expect(attachments.enqueueTranscribe).toHaveBeenCalledOnce();
    expect(queues.suggestions.enqueueSuggestion).toHaveBeenCalledOnce();
    const rows = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(rows).toHaveLength(2);
    const parent = rows.find((r) => r.contentText === 'Voice memo context');
    const child = rows.find((r) => r.contentAudioUrl);
    expect(parent?.sourceMetadata).toMatchObject({
      attachments: [
        expect.objectContaining({
          filename: 'memo.m4a',
          bucket: 'audio',
          audio_event_id: child?.id,
        }),
      ],
    });
    expect(child).toMatchObject({
      teamId: TEAM_ID,
      authorUserId: null,
      visibility: 'team',
    });
    expect(child?.contentAudioUrl).toContain('memo.m4a');
    expect(attachments.enqueueTranscribe).toHaveBeenCalledWith({
      rawEventId: child?.id,
      teamId: TEAM_ID,
      audioKey: child?.contentAudioUrl,
    });
  });

  it('stores inbound email audio without transcribe when the email meter is denied', async () => {
    await insertRestrictedFreeBillingAccount({ db: db as never, teamId: TEAM_ID });
    const queues = textQueueDeps();
    const attachments = attachmentDeps();
    const payload = inboundPayload('audio-deferred');
    payload.text = 'Voice memo context';
    payload.attachments = [attachment('memo.m4a', 'audio/mp4', 'audio-bytes')];

    await expect(
      handleInbound(
        { db: db as never, inboundDomain: 'inbound.test', attachments, ...queues },
        payload,
      ),
    ).resolves.toMatchObject({ ok: true, inserted: 1 });

    expect(attachments.uploadAudio).toHaveBeenCalledOnce();
    expect(attachments.enqueueTranscribe).not.toHaveBeenCalled();
    const rows = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    const parent = rows.find((r) => r.contentText === 'Voice memo context');
    const child = rows.find((r) => r.contentAudioUrl);
    expect(parent?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: true });
    expect(child?.sourceMetadata).toMatchObject({ transcription_deferred: true });
  });

  it('does not create raw events or agent work for malformed, unmatched, or memberless payloads', async () => {
    const queues = textQueueDeps();

    await expect(
      handleInbound({ db: db as never, inboundDomain: 'inbound.test', ...queues }, { nope: true }),
    ).resolves.toMatchObject({ ok: false, inserted: 0, reason: 'invalid_payload' });

    await expect(
      handleInbound(
        { db: db as never, inboundDomain: 'inbound.test', ...queues },
        {
          ...inboundPayload('unknown-team'),

          toAddresses: [{ email: 'missing@inbound.test', name: '' }],
        },
      ),
    ).resolves.toMatchObject({ ok: false, inserted: 0, reason: 'no_matching_team' });

    await db.delete(teamMembers).where(eq(teamMembers.teamId, TEAM_ID));
    await expect(
      handleInbound(
        { db: db as never, inboundDomain: 'inbound.test', ...queues },
        inboundPayload('memberless-team'),
      ),
    ).resolves.toMatchObject({ ok: true, inserted: 0 });

    const rows = await db.select().from(rawEvents);
    expect(rows).toHaveLength(0);
    expect(queues.extract.enqueueExtract).not.toHaveBeenCalled();
    expect(queues.embed.enqueueEmbed).not.toHaveBeenCalled();
    expect(queues.suggestions.enqueueSuggestion).not.toHaveBeenCalled();
  });

  it('falls back to team visibility for unverified private email with no real owner', async () => {
    await db.insert(teamVisibilityDefaults).values({
      teamId: TEAM_ID,
      source: 'email',
      visibility: 'private',
    });

    await expect(
      handleInbound(
        { db: db as never, inboundDomain: 'inbound.test' },
        inboundPayload('vendor-note'),
      ),
    ).resolves.toMatchObject({ ok: true, inserted: 1 });

    const [row] = await db.select().from(rawEvents).where(eq(rawEvents.teamId, TEAM_ID));
    expect(row?.source).toBe('email');
    expect(row?.authorUserId).toBeNull();
    expect(row?.visibility).toBe('team');
    expect(row?.visibilityOwnerUserId).toBeNull();
  });

  it('treats unexpected email specific-users defaults as binary team visibility', async () => {
    await db.insert(teamVisibilityDefaults).values({
      teamId: TEAM_ID,
      source: 'email',
      visibility: 'specific_users',
      visibilityUserIds: [USER_ID],
    });

    await expect(
      handleInbound(
        { db: db as never, inboundDomain: 'inbound.test' },
        inboundPayload('specific-users-default'),
      ),
    ).resolves.toMatchObject({ ok: true, inserted: 1 });

    const [row] = await db.select().from(rawEvents).where(eq(rawEvents.teamId, TEAM_ID));
    expect(row?.visibility).toBe('team');
    expect(row?.visibilityUserIds).toBeNull();
  });
  it('limits recovery reads to the explicit ingest principal and matching team/email', async () => {
    await handleInbound(
      { db: db as never, inboundDomain: 'inbound.test' },
      inboundPayload('scoped-recovery'),
    );
    const [parent] = await db.select().from(rawEvents).where(eq(rawEvents.teamId, TEAM_ID));
    if (!parent) throw new Error('Expected parent');
    const system = '00000000-0000-0000-0000-000000000000';
    await expect(
      withTeam(db as never, TEAM_ID, USER_ID).timeline.getEmailIngestRecoveryState(parent.id),
    ).rejects.toThrow('system principal');
    await expect(
      withTeam(db as never, TEAM_ID, USER_ID, {
        emailIngestRecovery: true,
      }).timeline.getEmailIngestRecoveryState(parent.id),
    ).rejects.toThrow('system principal');
    await expect(
      withTeam(db as never, TEAM_ID, system).timeline.getEmailIngestRecoveryState(parent.id),
    ).rejects.toThrow('system principal');
    await db
      .insert(teams)
      .values({ id: OTHER_TEAM_ID, name: 'Other recovery team', slug: 'other-recovery-team' });
    await expect(
      withTeam(db as never, OTHER_TEAM_ID, system, {
        emailIngestRecovery: true,
      }).timeline.getEmailIngestRecoveryState(parent.id),
    ).resolves.toBeNull();
    const scope = withTeam(db as never, TEAM_ID, system, { emailIngestRecovery: true });
    await expect(scope.timeline.getEmailIngestRecoveryState(parent.id)).resolves.toMatchObject({
      visibility: 'team',
    });
    await db.update(rawEvents).set({ source: 'web' }).where(eq(rawEvents.id, parent.id));
    await expect(scope.timeline.getEmailIngestRecoveryState(parent.id)).resolves.toBeNull();
    await db
      .update(rawEvents)
      .set({ source: 'email', sourceMetadata: { deleted: true } })
      .where(eq(rawEvents.id, parent.id));
    await expect(scope.timeline.getEmailIngestRecoveryState(parent.id)).resolves.toBeNull();
  });

  it('fails closed when a parent is restricted before missing audio recovery', async () => {
    const payload = inboundPayload('restricted-audio-recovery');
    payload.from = 'member@example.com';
    payload.fromAddress = { email: payload.from, name: 'Member' };
    payload.attachments = [attachment('memo.m4a', 'audio/mp4')];
    const attachments = attachmentDeps();
    attachments.uploadAudio.mockRejectedValueOnce(new Error('storage unavailable'));
    const deps = {
      db: db as never,
      inboundDomain: 'inbound.test',
      attachments,
      ...textQueueDeps(),
    };
    await expect(handleInbound(deps, payload)).resolves.toMatchObject({ ok: false });
    const [parent] = await db.select().from(rawEvents).where(eq(rawEvents.teamId, TEAM_ID));
    if (!parent) throw new Error('Expected parent');
    await withTeam(db as never, TEAM_ID, USER_ID).timeline.setEventVisibility(parent.id, {
      visibility: 'specific_users',
      visibilityUserIds: [USER_ID],
    });
    await expect(handleInbound(deps, payload)).resolves.toMatchObject({ ok: false });
    const rows = await db.select().from(rawEvents).where(eq(rawEvents.teamId, TEAM_ID));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.visibility).toBe('specific_users');
    expect(rows[0]?.visibilityUserIds).toEqual([USER_ID]);
    expect(attachments.uploadAudio).toHaveBeenCalledTimes(1);
    expect(attachments.enqueueTranscribe).not.toHaveBeenCalled();
  });

  it('does not enqueue a completed audio child when the inbound parent is replayed', async () => {
    const payload = inboundPayload('completed-audio-replay');
    payload.attachments = [attachment('memo.m4a', 'audio/mp4')];
    const attachments = attachmentDeps();
    const deps = {
      db: db as never,
      inboundDomain: 'inbound.test',
      attachments,
      ...textQueueDeps(),
    };
    await handleInbound(deps, payload);
    const childId = attachments.enqueueTranscribe.mock.calls[0]?.[0]?.rawEventId;
    if (!childId) throw new Error('Expected an audio child to be queued');
    await db
      .update(rawEvents)
      .set({ sourceMetadata: { transcribed_at: new Date().toISOString() } })
      .where(eq(rawEvents.id, childId));
    await handleInbound(deps, payload);
    expect(attachments.enqueueTranscribe).toHaveBeenCalledOnce();
  });

  it('resumes a crash after audio-child creation without duplicating children or documents', async () => {
    const payload = inboundPayload('retry-audio-and-document');
    payload.attachments = [
      { ...attachment('memo.m4a', 'audio/mp4'), id: 'audio-1' },
      { ...attachment('notes.pdf', 'application/pdf'), id: 'doc-1' },
    ];
    const attachments = attachmentDeps();
    const document = documentDeps();
    attachments.enqueueTranscribe.mockRejectedValueOnce(new Error('queue offline'));
    const deps = {
      db: db as never,
      inboundDomain: 'inbound.test',
      attachments,
      documents: document,
      ...textQueueDeps(),
    };
    expect(await handleInbound(deps, payload)).toMatchObject({
      ok: false,
      reason: 'team_ingest_failed',
    });
    payload.attachments = payload.attachments
      .slice()
      .reverse()
      .map((item) => ({ ...item, id: `resent-${item.id ?? item.name}` }));
    expect(await handleInbound(deps, payload)).toMatchObject({ ok: true, inserted: 0 });
    payload.providerId = 'another-provider-delivery';
    expect(await handleInbound(deps, payload)).toMatchObject({ ok: true, inserted: 0 });
    const events = await db.select().from(rawEvents).where(eq(rawEvents.teamId, TEAM_ID));
    expect(events).toHaveLength(2);
    expect(await db.select().from(documents).where(eq(documents.teamId, TEAM_ID))).toHaveLength(1);
    expect(await db.select().from(documentVersions)).toHaveLength(1);
    expect(attachments.enqueueTranscribe).toHaveBeenCalledTimes(2);
    expect(document.enqueueExtract).toHaveBeenCalledTimes(1);
    const charges = await db
      .select()
      .from(billingUsageLedger)
      .where(eq(billingUsageLedger.meterId, 'email_units'));
    expect(charges).toHaveLength(1);
    expect(Number(charges[0]?.nativeUnits)).toBe(1);
  });

  it('retries partial multi-team failure and preserves successful team deduplication', async () => {
    await db.insert(teams).values({
      id: OTHER_TEAM_ID,
      slug: 'team-b',
      name: 'Team B',
      inboundEmail: 'team-b@inbound.test',
      inboundSenderWhitelistEnabled: false,
    });
    await db.insert(teamMembers).values({ teamId: OTHER_TEAM_ID, userId: USER_ID, role: 'owner' });
    const payload = inboundPayload('partial-teams');
    payload.ccAddresses = [{ email: 'team-b@inbound.test', name: '' }];
    const queues = textQueueDeps();
    queues.extract.enqueueExtract
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('queue offline'));
    const deps = { db: db as never, inboundDomain: 'inbound.test', ...queues };
    expect(await handleInbound(deps, payload)).toMatchObject({
      ok: false,
      reason: 'team_ingest_failed',
    });
    expect(await handleInbound(deps, payload)).toMatchObject({ ok: true, inserted: 0 });
    const events = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(events).toHaveLength(2);
    expect(new Set(events.map((event) => event.teamId)).size).toBe(2);
  });

  it('routes forwarded recipient candidates only within the receiving domain', async () => {
    const payload = inboundPayload('forward-routing');
    payload.toAddresses = [{ email: 'team-a@evil.test', name: '' }];
    expect(
      await handleInbound({ db: db as never, inboundDomain: 'inbound.test' }, payload),
    ).toMatchObject({ reason: 'no_matching_team' });
    payload.receivedFor = ['team-a@inbound.test'];
    expect(
      await handleInbound({ db: db as never, inboundDomain: 'inbound.test' }, payload),
    ).toMatchObject({ ok: true, inserted: 1 });
  });
});
