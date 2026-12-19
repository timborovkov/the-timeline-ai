# @timeline/db

Drizzle ORM schema, migrations, and the `migrate` script for the Timeline Postgres database.

## Why it exists

One canonical schema definition shared by `apps/web`, `apps/worker`, and any future workspace consumer. The migrate entry point runs as a pre-deploy command on Railway and from web/worker startup under an advisory lock, so schema changes land before traffic and service-only redeploys converge before app code starts using the database.

## How to use

```ts
import { db } from "@timeline/db";
import { withTeam } from "@timeline/shared";

// teamId and userId come from the authenticated request context.
const scope = withTeam(db, teamId, userId);
const rows = await scope.timeline.listEvents({ limit: 10 });
```

All team-scoped reads must go through `withTeam(db, teamId, userId)` from `@timeline/shared` — never read `raw_events` directly without it.

Workspace commands:

```bash
bun run db:generate   # drizzle-kit generate after schema change
bun run db:migrate    # apply pending migrations
bun run db:studio     # local schema browser
```

## Schema guardrails

Reconciliation provenance now lives in source refs, source payload refs, and
reconciliation outputs. Migration `0056_legacy_provenance_cutover_guards.sql`
formally deprecates the old object `source_event_id`, object
`agent_suggested=true`, object-change `source_event_id`, and board-history
`source_event_id` provenance columns. Migration
`0057_legacy_provenance_editability.sql` keeps `NOT VALID` checks on the
append-only history tables and replaces the mutable entity checks with a
transition-aware trigger. Historical entity rows therefore remain editable for
unrelated fields and can clear legacy values, while inserts and updates still
cannot introduce new legacy provenance.

Migration `0060_task_categories.sql` adds the indexed current task-category
state, append-only assignment history, category revision rows, and durable
project-invalidation cursors. Primary project ownership remains a canonical
task-to-project `child` relationship in `entity_relationships`, with database
guards preventing a task from acquiring a second primary project.

Migration `0063_conversation_surfaces.sql` adds the text
`chat_sessions.surface` discriminator, the provider-neutral active-session
link, and the durable direct-agent turn ledger. Surface identifiers and external
conversation keys stay opaque so future providers do not need
provider-specific session columns.

Migration `0064_chat_message_sequence.sql` gives every persisted chat message a
monotonic sequence and indexes sessions by that sequence. Existing rows are
backfilled deterministically by session, creation time, and id before the
insert default is enabled. Conversation replay and web hydration therefore
preserve user/assistant insertion order even when one transaction gives both
messages the same timestamp.

Migration `0066_monday_conversation_tombstones.sql` restricts tombstones to the
Monday provider using a text comparison. This preserves the constraint while
allowing a fresh Postgres database to apply the earlier enum addition and this
migration in the same transaction. Validate fresh migration histories against
Postgres as well as PGlite; PGlite does not enforce Postgres's restriction on
using newly added enum values before commit.

Migration `0070_ingest_webhook_event_class.sql` adds a provider-agnostic
`event_class` on ingest webhooks so custom sources can declare communication,
work-record, pulse, incident, artifact, or schedule rows.

Migration `0071_chat_session_context_trail.sql` stores the dashboard views
attached to a web Ask conversation on `chat_sessions.context_trail`. The trail
is current-view first, capped, and used for prompt context plus linked badges
in full Ask.

Migration `0092_inbound_members_default.sql` enables inbound sender restrictions for
all existing teams and makes them the default for new teams. Explicit extra
senders are preserved; active member addresses are resolved at ingestion time.

## Connection guardrails

Runtime Postgres clients should come from `createPgClient()` or `getDb()`, not a
direct `postgres()` call. The shared builder applies:

- postgres.js 4 with `infer: true`, so Date, boolean, bigint, bytea, and array
  parameters keep v3 JavaScript typing instead of the v4 server-typed default.
- `application_name` labels for lock diagnosis (`timeline-web`,
  `timeline-worker`, `timeline-migrator`, `timeline-migration-waiter`,
  `timeline-reset`, or `timeline-script`).
- Pool lifecycle limits: 10 second connection timeout, 30 second idle timeout,
  and 30 minute max connection lifetime.
- Session fuses: 10 second `lock_timeout`, 120 second `statement_timeout`, and
  60 second `idle_in_transaction_session_timeout`.

The migrator uses one connection, a 10 second lock wait, and a 10 minute
statement budget so blocked deploys fail clearly while legitimate schema work
has room to finish.

## Where it fits

- Deploy/startup migration wiring: [docs/railway.html](../../docs/railway.md).
- Team-scope contract: [packages/shared/README.md](../shared/README.md).
- Product purpose and positioning: [product brief](../../docs/product-brief.md).
