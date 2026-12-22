import { type AnyColumn, type SQL, sql } from 'drizzle-orm';
import {
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { EVENT_SOURCES } from '#src/contracts/event-sources.js';
import { EVENT_VISIBILITIES } from '#src/contracts/workspace-access.js';
import { teams } from '#src/schema/teams.js';
import { users } from '#src/schema/users.js';

export const eventSource = pgEnum('event_source', EVENT_SOURCES);

/**
 * Team-visible captured text that extraction has not finished, failed or given
 * up on. Job recovery's stuck-extraction reads and the partial index below
 * share this text: Postgres uses a partial index only when the query restates
 * its predicate, so keep the values literal.
 */
export function rawEventExtractionPending(columns: {
  visibility: AnyColumn;
  contentText: AnyColumn;
  sourceMetadata: AnyColumn;
}): SQL {
  const { visibility, contentText, sourceMetadata } = columns;
  return sql`(${visibility} = 'team' AND ${contentText} IS NOT NULL AND ${sourceMetadata} ->> 'extracted_at' IS NULL AND ${sourceMetadata} ->> 'extraction_model_version' IS NULL AND ${sourceMetadata} ->> 'extraction_failed_at' IS NULL AND ${sourceMetadata} ->> 'reconcile_giveup_extract' IS NULL)`;
}

export const eventVisibility = pgEnum('event_visibility', EVENT_VISIBILITIES);

export const rawEvents = pgTable(
  'raw_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    authorUserId: uuid('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    source: eventSource('source').notNull(),
    contentText: text('content_text'),
    contentAudioUrl: text('content_audio_url'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    visibility: eventVisibility('visibility').notNull().default('team'),
    visibilityUserIds: uuid('visibility_user_ids').array(),
    visibilityOwnerUserId: uuid('visibility_owner_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    sourceMetadata: jsonb('source_metadata').notNull().default({}),
  },
  (table) => [
    index('raw_events_team_idx').on(table.teamId),
    index('raw_events_team_occurred_idx').on(table.teamId, table.occurredAt),
    index('raw_events_team_occurred_id_idx').on(table.teamId, table.occurredAt, table.id),
    index('raw_events_team_author_occurred_id_idx').on(
      table.teamId,
      table.authorUserId,
      table.occurredAt,
      table.id,
    ),
    index('raw_events_team_source_occurred_id_idx').on(
      table.teamId,
      table.source,
      table.occurredAt,
      table.id,
    ),
    uniqueIndex('raw_events_team_id_unq').on(table.teamId, table.id),
    index('raw_events_author_idx').on(table.authorUserId),
    index('raw_events_visibility_owner_idx').on(table.teamId, table.visibilityOwnerUserId),
    // Idempotency: Telegram delivers the same update_id on retry when we
    // 5xx, time out, or crash before responding. The partial unique index
    // makes the second insert a no-op via ON CONFLICT DO NOTHING.
    uniqueIndex('raw_events_telegram_update_id_unq')
      .on(sql`((${table.sourceMetadata} ->> 'tg_update_id'))`)
      .where(sql`${table.source} = 'telegram' AND ${table.sourceMetadata} ? 'tg_update_id'`),
    // Phase 7: email idempotency. Resend retries on 5xx (and silent timeouts);
    // a forged Message-ID also lets one team's payload collide with another's,
    // so the uniqueness is scoped per team — both teams can hold a row keyed on
    // the same Message-ID, and ON CONFLICT DO NOTHING dedups within a team.
    uniqueIndex('raw_events_email_message_id_unq')
      .on(table.teamId, sql`((${table.sourceMetadata} ->> 'message_id'))`)
      .where(sql`${table.source} = 'email' AND ${table.sourceMetadata} ? 'message_id'`),
    // Phase 10: one consolidated raw_event per finalized meeting. Same
    // per-team scoping as email so a forged provider id can't collide
    // across teams.
    // No `source = 'meeting'` filter: the enum value is added in the same
    // drizzle transaction as this index (Postgres 55P04 — unsafe use of
    // new enum value), and a `source::text` cast is STABLE so rejected by
    // 42P17. The JSONB-key check is sufficient because only the meeting
    // ingest path sets `meeting_chunk_provider_id` (see
    // packages/shared/src/meetings/scope.ts).
    uniqueIndex('raw_events_meeting_chunk_id_unq')
      .on(table.teamId, sql`((${table.sourceMetadata} ->> 'meeting_chunk_provider_id'))`)
      .where(sql`${table.sourceMetadata} ? 'meeting_chunk_provider_id'`),
    // Phase 11 — Integration sync idempotency. Every integration event
    // carries source_metadata.dedup_key (provider:resource:externalId or
    // similar). Per-team uniqueness so two teams that mirror the same
    // external object (e.g. both Linear-connected to the same issue id
    // via cross-team workspaces) don't collide.
    //
    // No `source = 'integration'` filter for the same Postgres 55P04
    // reason that gated the Phase 10 meeting index above. `dedup_key`
    // is only ever set by `event-writer.ts`, so JSONB-key existence is
    // sufficient.
    uniqueIndex('raw_events_integration_dedup_unq')
      .on(table.teamId, sql`((${table.sourceMetadata} ->> 'dedup_key'))`)
      .where(sql`${table.sourceMetadata} ? 'dedup_key'`),
    index('raw_events_notion_page_observed_idx')
      .on(
        table.teamId,
        sql`((${table.sourceMetadata} ->> 'integration_id'))`,
        sql`((${table.sourceMetadata} -> 'notion' ->> 'page_id'))`,
        table.createdAt.desc(),
        table.id.desc(),
      )
      .where(sql`${table.sourceMetadata} ->> 'provider' = 'notion'`),
    uniqueIndex('raw_events_slack_event_id_unq')
      .on(sql`((${table.sourceMetadata} ->> 'slack_event_id'))`)
      .where(sql`${table.sourceMetadata} ? 'slack_event_id'`),
    uniqueIndex('raw_events_ingest_webhook_dedup_unq')
      .on(table.teamId, sql`((${table.sourceMetadata} ->> 'ingest_webhook_dedup_key'))`)
      .where(sql`${table.sourceMetadata} ? 'ingest_webhook_dedup_key'`),
    // The deferred-enrichment and deferred-transcription flushes scan every
    // workspace on a short interval; without these they read the whole table.
    index('raw_events_billing_deferred_flush_idx')
      .on(
        sql`(COALESCE(${table.sourceMetadata} ->> 'billing_enrichment_checked_at', ''))`,
        table.id,
      )
      .where(sql`${table.sourceMetadata} ->> 'billing_enrichment_deferred' = 'true'`),
    index('raw_events_transcription_deferred_flush_idx')
      .on(
        sql`(COALESCE(${table.sourceMetadata} ->> 'transcription_deferred_checked_at', ''))`,
        table.id,
      )
      .where(sql`${table.sourceMetadata} ->> 'transcription_deferred' = 'true'`),
    // Moment lookups and GitHub task proposals find integration events by
    // external ID. Without these they walk every integration event in the team.
    index('raw_events_team_external_object_idx').on(
      table.teamId,
      sql`((${table.sourceMetadata} ->> 'external_object_id'))`,
    ),
    index('raw_events_team_external_event_idx').on(
      table.teamId,
      sql`((${table.sourceMetadata} ->> 'external_event_id'))`,
    ),
    // The arrived-in-window timeline read and job recovery bound or order by
    // created_at; without this they read the whole team.
    index('raw_events_team_created_idx').on(table.teamId, table.createdAt),
    // Job recovery's stuck-extraction reads restate this predicate.
    index('raw_events_extraction_pending_idx')
      .on(table.teamId, table.createdAt)
      .where(rawEventExtractionPending(table)),
    // Provider-filtered reads page by occurred_at within one provider. Any
    // `->> 'provider' = value` filter implies the predicate.
    index('raw_events_team_provider_occurred_id_idx')
      .on(table.teamId, sql`((${table.sourceMetadata} ->> 'provider'))`, table.occurredAt, table.id)
      .where(sql`${table.sourceMetadata} ->> 'provider' IS NOT NULL`),
  ],
);
