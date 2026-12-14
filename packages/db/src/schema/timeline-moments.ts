import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { eventSource, eventVisibility, rawEvents } from '#src/schema/raw-events.js';
import { teams } from '#src/schema/teams.js';

/**
 * Derived, rebuildable projection of `raw_events` into readable moments.
 * Every member shares one audience envelope, so the row's visibility columns
 * are the exact audience of its evidence and `withTeam` filters it the same
 * way it filters `raw_events`.
 */
export const timelineMoments = pgTable(
  'timeline_moments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    momentKey: text('moment_key').notNull(),
    /** Grouping family plus audience; open chat sessions are found through it. */
    groupScope: text('group_scope').notNull(),
    legacyKeys: text('legacy_keys')
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    kind: text('kind').notNull(),
    eventClass: text('event_class').notNull(),
    visualWeight: text('visual_weight').notNull(),
    visibility: eventVisibility('visibility').notNull(),
    visibilityOwnerUserId: uuid('visibility_owner_user_id'),
    /** Private evidence is also visible to its author, matching `rawEventVisibleToUser`. */
    visibilityAuthorUserId: uuid('visibility_author_user_id'),
    visibilityUserIds: uuid('visibility_user_ids').array(),
    source: eventSource('source').notNull(),
    sourceLabel: text('source_label').notNull(),
    actorLabel: text('actor_label').notNull(),
    contextLabel: text('context_label').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }).notNull(),
    eventCount: integer('event_count').notNull(),
    deterministicTitle: text('deterministic_title').notNull(),
    deterministicSubtitle: text('deterministic_subtitle'),
    deterministicPreview: text('deterministic_preview'),
    aiTitle: text('ai_title'),
    aiSummary: text('ai_summary'),
    aiTopicLabels: jsonb('ai_topic_labels'),
    aiModel: text('ai_model'),
    aiPromptVersion: text('ai_prompt_version'),
    aiGeneratedAt: timestamp('ai_generated_at', { withTimezone: true }),
    aiSourceFingerprint: text('ai_source_fingerprint'),
    /** Fingerprint of the member evidence, refreshed with every recompute. */
    sourceFingerprint: text('source_fingerprint').notNull(),
    /**
     * Counts source edits to members. Part of the fingerprint, so a rebuild
     * replay can never restore the fingerprint an older headline was keyed to.
     */
    evidenceRevision: integer('evidence_revision').notNull().default(0),
    /** Set when changed evidence needs a generated headline; the worker delivers it. */
    headlineRequestedAt: timestamp('headline_requested_at', { withTimezone: true }),
    metadata: jsonb('metadata').notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('timeline_moments_team_key_unq').on(table.teamId, table.momentKey),
    index('timeline_moments_team_ended_id_idx').on(
      table.teamId,
      table.endedAt.desc(),
      table.id.desc(),
    ),
    index('timeline_moments_team_scope_ended_idx').on(
      table.teamId,
      table.groupScope,
      table.endedAt,
    ),
    index('timeline_moments_team_source_ended_idx').on(
      table.teamId,
      table.source,
      table.endedAt.desc(),
    ),
    index('timeline_moments_legacy_keys_idx').using('gin', table.legacyKeys),
    index('timeline_moments_headline_requested_idx')
      .on(table.headlineRequestedAt)
      .where(sql`${table.headlineRequestedAt} IS NOT NULL`),
  ],
);

export const timelineMomentEvents = pgTable(
  'timeline_moment_events',
  {
    teamId: uuid('team_id').notNull(),
    momentId: uuid('moment_id')
      .notNull()
      .references(() => timelineMoments.id, { onDelete: 'cascade' }),
    rawEventId: uuid('raw_event_id')
      .notNull()
      .references(() => rawEvents.id, { onDelete: 'cascade' }),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.momentId, table.rawEventId] }),
    // One moment per event: the projection never double-counts evidence.
    uniqueIndex('timeline_moment_events_team_raw_event_unq').on(table.teamId, table.rawEventId),
    index('timeline_moment_events_moment_occurred_idx').on(table.momentId, table.occurredAt),
  ],
);

/**
 * Work queue filled by a `raw_events` trigger, so every writer is covered.
 * `raw_event_id` rows (re)assign an event; `moment_id` rows recompute a
 * moment whose member was deleted.
 */
export const timelineMomentRefreshQueue = pgTable(
  'timeline_moment_refresh_queue',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    teamId: uuid('team_id').notNull(),
    rawEventId: uuid('raw_event_id'),
    momentId: uuid('moment_id'),
    /** Bumped by each source change; a drain acknowledges only the generation it read. */
    generation: integer('generation').notNull().default(1),
    queuedAt: timestamp('queued_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('timeline_moment_refresh_queue_event_unq')
      .on(table.rawEventId)
      .where(sql`${table.rawEventId} IS NOT NULL`),
    uniqueIndex('timeline_moment_refresh_queue_moment_unq')
      .on(table.momentId)
      .where(sql`${table.momentId} IS NOT NULL`),
    index('timeline_moment_refresh_queue_team_queued_idx').on(table.teamId, table.queuedAt),
  ],
);

/**
 * Ids of the moments a reset dropped, per event, kept until the rebuild hands
 * them on. Stored rather than held in memory so an interrupted reset can be
 * rerun without losing the ids saved pins and links still use.
 */
export const timelineMomentResetAliases = pgTable(
  'timeline_moment_reset_aliases',
  {
    teamId: uuid('team_id').notNull(),
    rawEventId: uuid('raw_event_id')
      .notNull()
      .references(() => rawEvents.id, { onDelete: 'cascade' }),
    keys: text('keys').array().notNull(),
  },
  (table) => [primaryKey({ columns: [table.teamId, table.rawEventId] })],
);
