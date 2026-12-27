import { entities, objectIdentityFacets, rawEvents, type Db } from '@timeline/db';
import type { EventSource } from '@timeline/db/contracts/event-sources';
import { and, eq, isNull, or, sql } from 'drizzle-orm';

import { normalizeIdentityFacet } from '#src/objects/identity-facets.js';
import { recordFromUnknown } from '#src/objects/row.js';
import {
  agentCaptureFromEvent,
  agentLabel,
  agentSurfaceLabel,
} from '#src/timeline/agent-capture.js';

export interface SenderContext {
  source: EventSource;
  displayName: string | null;
  handle: string | null;
  externalId: string | null;
  provider: string | null;
}

export interface ResolvedSenderObject {
  id: string;
  canonicalName: string;
  aliases: string[];
  linkedUserId: string | null;
}

export type SenderResolutionStatus = 'resolved' | 'unresolved' | 'ambiguous';

export interface ResolvedSender {
  sender: SenderContext | null;
  resolvedSenderObject: ResolvedSenderObject | null;
  senderResolutionStatus: SenderResolutionStatus;
}

interface SenderEvent {
  id: string;
  source: EventSource;
  authorUserId: string | null;
  sourceMetadata: unknown;
}

interface EmailPerson {
  name: string | null;
  email: string | null;
}

function metadataText(meta: Record<string, unknown>, key: string): string | null {
  const value = meta[key];
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number') return String(value);
  return null;
}

function emailPerson(value: unknown): EmailPerson {
  const record = recordFromUnknown(value);
  const trimmed = (field: unknown) =>
    typeof field === 'string' && field.trim() ? field.trim() : null;
  return { name: trimmed(record.name), email: trimmed(record.email) };
}

/** The forwarded original sender when present, else the direct `from`. */
function originalEmailPerson(meta: Record<string, unknown>): EmailPerson {
  const forwarded = recordFromUnknown(meta.forwarded_from);
  return Object.keys(forwarded).length > 0
    ? emailPerson(forwarded.from ?? meta.forwarded_from)
    : emailPerson(meta.from);
}

/** Who the message is from: the forwarded original first, then the envelope sender. */
export function emailSenderAddress(sourceMetadata: unknown): string | null {
  const meta = recordFromUnknown(sourceMetadata);
  return originalEmailPerson(meta).email ?? emailEnvelopeAddress(meta);
}

/** Who delivered the message: the direct `from`, ignoring any forwarded original. */
export function emailEnvelopeAddress(sourceMetadata: unknown): string | null {
  const meta = recordFromUnknown(sourceMetadata);
  return (
    emailPerson(meta.from).email ??
    metadataText(meta, 'from_email') ??
    metadataText(meta, 'sender_email')
  );
}

/** Evidence label for an email sender: any name or address, original before envelope. */
export function emailSenderLabel(sourceMetadata: unknown): string | null {
  const meta = recordFromUnknown(sourceMetadata);
  const forwarded = recordFromUnknown(meta.forwarded_from);
  const original = emailPerson(forwarded.from ?? meta.forwarded_from);
  const direct = emailPerson(meta.from);
  return (
    original.name ??
    original.email ??
    direct.name ??
    direct.email ??
    metadataText(meta, 'from_name') ??
    metadataText(meta, 'from_email') ??
    metadataText(meta, 'sender_email')
  );
}

/** SQL twin of `emailSenderAddress`, lower-cased for identity-facet matching. */
export function emailSenderAddressSql() {
  return sql`lower(coalesce(${rawEvents.sourceMetadata} #>> '{forwarded_from,from,email}', ${rawEvents.sourceMetadata} #>> '{forwarded_from,email}', ${rawEvents.sourceMetadata} #>> '{from,email}', ${rawEvents.sourceMetadata} ->> 'from_email', ${rawEvents.sourceMetadata} ->> 'sender_email'))`;
}

export function telegramHandle(username: string): string {
  return `@${username.replace(/^@/, '')}`;
}

function senderContextForEvent(event: {
  source: EventSource;
  sourceMetadata: unknown;
}): SenderContext | null {
  const meta = recordFromUnknown(event.sourceMetadata);
  if (event.source === 'telegram') {
    const username = metadataText(meta, 'tg_username');
    return {
      source: event.source,
      displayName: metadataText(meta, 'tg_sender_name'),
      handle: username ? telegramHandle(username) : null,
      externalId: metadataText(meta, 'tg_user_id'),
      provider: 'telegram',
    };
  }
  if (event.source === 'slack') {
    return {
      source: event.source,
      displayName: metadataText(meta, 'slack_sender_name'),
      handle: metadataText(meta, 'slack_sender_id'),
      externalId: metadataText(meta, 'slack_sender_id'),
      provider: metadataText(meta, 'slack_workspace_id'),
    };
  }
  if (event.source === 'email') {
    const email = emailSenderAddress(meta);
    return {
      source: event.source,
      displayName: originalEmailPerson(meta).name ?? metadataText(meta, 'from_name') ?? email,
      handle: email,
      externalId: email,
      provider: 'email',
    };
  }
  const agent = agentCaptureFromEvent(event);
  if (agent) {
    return {
      source: event.source,
      displayName: agentLabel(agent.identity),
      handle: null,
      externalId: agent.identity.session,
      provider: agentSurfaceLabel(agent.identity),
    };
  }
  return null;
}

interface SenderCandidate {
  eventId: string;
  kind: 'telegram' | 'slack' | 'email' | 'timeline_user';
  normalizedValue?: string;
  externalId?: string | null;
  linkedUserId?: string | null;
}

function senderCandidatesForEvent(event: SenderEvent): SenderCandidate[] {
  const meta = recordFromUnknown(event.sourceMetadata);
  const candidates: SenderCandidate[] = [];
  if (event.authorUserId) {
    candidates.push({
      eventId: event.id,
      kind: 'timeline_user',
      normalizedValue: event.authorUserId.toLowerCase(),
      linkedUserId: event.authorUserId,
    });
  }
  if (event.source === 'telegram') {
    const username = metadataText(meta, 'tg_username');
    const tgUserId = metadataText(meta, 'tg_user_id');
    if (username) {
      candidates.push({
        eventId: event.id,
        kind: 'telegram',
        normalizedValue: normalizeIdentityFacet('telegram', username),
      });
    }
    if (tgUserId) candidates.push({ eventId: event.id, kind: 'telegram', externalId: tgUserId });
  } else if (event.source === 'slack') {
    const senderId = metadataText(meta, 'slack_sender_id');
    if (senderId) {
      candidates.push({
        eventId: event.id,
        kind: 'slack',
        normalizedValue: senderId,
        externalId: senderId,
      });
    }
  } else if (event.source === 'email') {
    const email = emailSenderAddress(meta);
    if (email) {
      candidates.push({
        eventId: event.id,
        kind: 'email',
        normalizedValue: normalizeIdentityFacet('email', email),
      });
    }
  }
  return candidates;
}

/** Match each event's sender to an approved identity facet; several objects mean ambiguous. */
export async function resolveSenderContexts(
  db: Db,
  teamId: string,
  events: SenderEvent[],
): Promise<Map<string, ResolvedSender>> {
  const result = new Map<string, ResolvedSender>();
  for (const event of events) {
    result.set(event.id, {
      sender: senderContextForEvent(event),
      resolvedSenderObject: null,
      senderResolutionStatus: 'unresolved',
    });
  }
  const candidatesByEventId = new Map(
    events.map((event) => [event.id, senderCandidatesForEvent(event)] as const),
  );
  const candidates = Array.from(candidatesByEventId.values()).flat();
  if (candidates.length === 0) return result;

  const facetConditions = candidates
    .map((candidate) => {
      if (candidate.kind === 'timeline_user' && candidate.linkedUserId) {
        return and(
          eq(objectIdentityFacets.kind, 'timeline_user'),
          eq(objectIdentityFacets.linkedUserId, candidate.linkedUserId),
        );
      }
      const alternatives = [];
      if (candidate.normalizedValue) {
        alternatives.push(eq(objectIdentityFacets.normalizedValue, candidate.normalizedValue));
      }
      if (candidate.externalId)
        alternatives.push(eq(objectIdentityFacets.externalId, candidate.externalId));
      if (alternatives.length === 0) return undefined;
      return and(eq(objectIdentityFacets.kind, candidate.kind), or(...alternatives));
    })
    .filter((condition): condition is NonNullable<typeof condition> => Boolean(condition));
  if (facetConditions.length === 0) return result;

  const rows = await db
    .select({
      kind: objectIdentityFacets.kind,
      normalizedValue: objectIdentityFacets.normalizedValue,
      externalId: objectIdentityFacets.externalId,
      linkedUserId: objectIdentityFacets.linkedUserId,
      entityId: entities.id,
      canonicalName: entities.canonicalName,
      aliases: entities.aliases,
    })
    .from(objectIdentityFacets)
    .innerJoin(entities, eq(entities.id, objectIdentityFacets.entityId))
    .where(
      and(
        eq(objectIdentityFacets.teamId, teamId),
        eq(objectIdentityFacets.status, 'approved'),
        eq(entities.teamId, teamId),
        isNull(entities.mergedIntoId),
        or(...facetConditions),
      ),
    );

  for (const event of events) {
    const eventCandidates = candidatesByEventId.get(event.id) ?? [];
    const matches = rows.filter((row) =>
      eventCandidates.some((candidate) => {
        if (candidate.kind !== row.kind) return false;
        if (candidate.kind === 'timeline_user') return candidate.linkedUserId === row.linkedUserId;
        const normalizedMatches =
          candidate.normalizedValue !== undefined &&
          candidate.normalizedValue === row.normalizedValue;
        const externalMatches =
          candidate.externalId !== undefined &&
          candidate.externalId !== null &&
          candidate.externalId === row.externalId;
        return normalizedMatches || externalMatches;
      }),
    );
    const byEntity = new Map<string, (typeof matches)[number]>();
    for (const match of matches) byEntity.set(match.entityId, match);
    const current = result.get(event.id);
    if (!current) continue;
    if (byEntity.size === 1) {
      const match = byEntity.values().next().value;
      if (!match) continue;
      const aliases = Array.isArray(match.aliases)
        ? (match.aliases as unknown[]).filter((v): v is string => typeof v === 'string')
        : [];
      result.set(event.id, {
        ...current,
        resolvedSenderObject: {
          id: match.entityId,
          canonicalName: match.canonicalName,
          aliases,
          linkedUserId: match.linkedUserId,
        },
        senderResolutionStatus: 'resolved',
      });
    } else if (byEntity.size > 1) {
      result.set(event.id, { ...current, senderResolutionStatus: 'ambiguous' });
    }
  }
  return result;
}
