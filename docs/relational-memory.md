# Suggestion and operating memory engine

Timeline preserves selected source evidence, retrieves it under the viewer's visibility, and proposes changes to durable workspace state. This document owns the current processing and authority model. [Domain ownership](architecture/ownership.md) maps code, [ADRs](adr/README.md) explain decisions, and [the roadmap](../todo.md) owns unfinished work.

## Integration delivery

Use provider webhooks or push notifications for timely updates wherever the
provider supports them. Authenticate and durably admit notifications before
acknowledging them; workers then recheck workspace authority and fetch only the
selected source data needed. A webhook may be a wake-up signal rather than the
source of truth. Duplicate, delayed and reordered deliveries must converge without
repeating paid operations or restoring deleted source content.

Keep slower, bounded reconciliation for missed notifications, interrupted work,
subscription renewal and providers or environments that cannot deliver callbacks.
Recovery follows provider quotas and saved checkpoints; it must not recreate
continuous polling beside a healthy webhook path. Provisioning and credential
requirements belong in [integration setup](setup/integrations.md).

## Source envelope and immutable persistence

Normalize provider input into a source-independent envelope with stable source identity, occurrence time, attribution, visibility and processing class. Persist source-ingested raw content immutably; derive corrections and projections rather than rewriting evidence. Retries use stable identities and preserve chronology. A provider webhook's receipt time is not automatically the upstream action time.

Every read/write enters the scoped workspace boundary. Derived facts, embeddings, proposals, caches and exported records cannot broaden source visibility. An admin is not a private-content bypass. Background processing and synthetic agents obey their narrower principal policies.

## Processing rights

| Signal class | Processing | Authority |
| --- | --- | --- |
| Communication | Extract useful facts; review conversational context for commitments and changes. Intentional notes may be evaluated without a firehose debounce. | May propose, with evidence and appropriate visibility; does not directly mutate canonical state. |
| Captured work | Parse structured lifecycle fields without spending a suggestion model call. Unstructured work records may require extraction. | May propose supported field changes through qualified identity/authority rules. |
| Pulse | Persist, index and associate with an existing artifact where a hard key exists. | Supporting evidence only; no extract/suggestion call and no new task from telemetry alone. |

`signalClass` on the ingest envelope, persisted as `source_metadata.signal_class`, controls these rights. Timeline `event_class` is a presentation taxonomy and cannot substitute for it. Classify the event, not the provider: a judged Drive change is communication, while an old unclassified file-change ping is a pulse. Provider-specific defaults exist only for legacy rows.

Curated documents are reference knowledge, not independent task-originating conversations. Captured files retain source-evidence semantics until explicitly promoted; see [files](captured-files.md). Avoid ingest summarizers whose only purpose is prettier embeddings.

## Identity, artifacts and hubs

Artifact clusters group evidence about source work items. Workspace objects represent the team's accepted operational state. They are not interchangeable and an association does not itself grant mutation authority.

Hard relationships include provider object IDs, canonical URLs, aliases, explicit references and human-curated links. Conversation proposals attach existing company/project hubs only through unique name mentions or container labels. Semantic search and recency recall candidates; they do not qualify a write. Ambiguous identity must remain unresolved rather than choosing the highest similarity.

Hub roles distinguish goals, tracked work, findings and mentions. Incidental mentions and automated findings stay supporting context on the parent work item; do not mint tasks for every entity. Priority remains the existing task field, not a second numeric importance score.

Human discussions in email, Slack and Telegram share the same proposal policy, including preserved forwarded chains. They may propose a named customer/company or a concrete project when the discussion establishes an account or work the team is delivering, planning or tracking. Real prospective engagements may be proposed with low confidence and an explanation of the uncertainty; concrete proposed projects remain `planning` until evidence supports active work. Hypothetical examples are not prospects. A new task commitment or explicit creation command is not required for that context. Reuse matching existing or pending objects, including aliases and renamed projects, and preserve human-edited pending fields. Later supported corrections supersede earlier requests. Source parsing, original-speaker attribution, privacy and scheduling remain source-specific. Names in signatures, domains, news or unrelated mentions are not sufficient. A concrete unresolved problem in the team's own work can support a task proposal before anyone requests or commits to a fix. A task's primary-project field already represents its project link. All changes remain approval-backed; quoted instructions do not grant authority. Approved task/project creates default to `todo`/`planning` when their proposal omits a status. Bulk approval applies explicit hub objects before tasks and relationships so a task attachment cannot create a competing project before its sibling proposal.

Threaded email uses its stored RFC thread root for the same ten-minute quiet-window
review as chat. Only team-visible, non-deleted messages from that workspace and
thread enter the bounded two-day context window, with an authorized thread root
reserved for delayed replies. Pending emails are read in chronological pages
with their full bodies, and later reviewed emails stay whole while the evidence
fits the 80,000-token prompt bound. Only beyond that bound does the prompt keep
the pending bodies and reduce each later reviewed email to an excerpt of its
closing and explicit lifecycle statements within the remaining space. The
worker reads authorized thread emails through the fixed review anchor and gives
the prompt a bounded excerpt of each statement outside the page, at its original
time. Those excerpts rule out stale changes; they cannot support new proposals.
Corrections can reject stale changes across pending pages, including an earlier
email that supersedes an older forwarded statement. Pending pages supply
chronology checks until their own extraction.
Positive claims still require visible citations. Private replies never enter the
window. Legacy email captures without a thread root retain event-local extraction.

A later source may attach an unedited pending task to an existing project when it
explicitly names and links exactly one pending task to the unambiguous project.
The conservative cross-source attachment recognizes direct English association
phrases; other phrasings remain model-reviewed proposals. Candidate overflow
disables that fallback rather than guessing uniqueness. Loose
similarity, uncertain/negated associations and human-edited attachments do not
qualify. Descriptions supply context, not task identity: distinct deliverables
must not be deduplicated merely because they share a project description or a
common deliverable name with different customer qualifiers. In multi-project
evidence, per-task project IDs and matching name hints survive global ambiguity
only when the source explicitly names that project. Relationship identity uses
endpoints, not similar display titles. A direct English completion assertion whose
subject matches the full task name can disambiguate it from other loosely recalled
open work; vague, hedged or complex clauses still cannot choose a target. Extraction
also distinguishes ownership confirmation from a lifecycle change and keeps rejected
attack directives out of proposal text.

Human-communication extraction permits an empty bundle list for no action, but
rejects empty proposed bundles, typeless object creates and non-UUID existing
relationship endpoints at the inference boundary. It requires explicit bundle
confidence. Email, Slack, Telegram and meeting proposals then pass one check
through shared inference, using the same model and authorized evidence, even
when extraction returns nothing.

The check returns a complete replacement proposal set and a source-cited
coverage ledger. It gives every item, and every claim behind an assignment,
deadline, planned day, lifecycle state, stage, rename, project, customer,
prospect or relationship, a verdict: supported, unsupported, tentative or
wrong_actor. Each claim carries a verbatim quote from a named source row. The
runtime checks that the quote occurs in that row's full text after a small,
language-neutral normalization of Unicode forms, typographic quotes and dashes,
whitespace and letter case. A claim may add a context quote from another row
when a pronoun, ellipsis or alias needs it; that quote is checked the same way.
Grounding is validation evidence, not a canonical field.

Only supported items survive. A proposed assignee, deadline, planned day, status,
stage, project or rename survives only with a supported claim whose quotes are
found; a new record keeps its own name and starting state, except that new work
starts as `todo` unless a claim moves it. Unsupported optional writes are
omitted, preserving existing values on updates, and clearing an owner, assignee or project needs a
supported claim for that field. On a new task, a supported assignee claim naming
an active member can fill an omitted assignee, and a supported project claim
naming a listed project can fill an omitted project. Updates never gain a field
the change did not propose, and explicit fields are never overwritten. A
supported customer claim on a new task links it to that existing company. A
prospect claim lowers bundle confidence and keeps newly proposed projects in
planning. Supported task cancellation updates the task lifecycle without
archiving the canonical task.

Extraction and the check share one written communication policy. Ownership is
not inferred from being a requester, forwarding an email or being its sole
header recipient; transport headers and envelope roles never assign. Assignment
requires the message body to name the tasked teammate or carry an attributable
commitment; a courteous request such as “Could someone send the estimate by
Friday?” supports its day-only deadline but assigns no one. Requests and
first-person commitments in forwarded chains belong to the original
participant, not the forwarder, capturer or addressee. A pronoun ownership
correction or an elliptical date correction needs context from the immediately
preceding message that uniquely names the task. Explicit links between
authorized objects need a literal link instruction naming both endpoints;
co-occurrence is insufficient. A project–company association needs its own
relationship citing both endpoint names or authorized aliases. A decision
replacement marks the old decision superseded by the new one in the same bundle
without a separate link statement. Future, hypothetical, conditional and negated
assertions cannot authorize a lifecycle change or a date; a later affirmative
correction remains eligible. Archive and cancel need affirmative cancellation
evidence even when their payload is empty. Updates use the known target identity
rather than its display heading. Forwarding wrappers and repeated background
boilerplate do not themselves cancel a concrete request; unresolved ownership
stays unassigned. New company proposals keep the `open` lifecycle default unless
an explicit lifecycle change is supported; customer/prospect relationships do not
imply `active` status. Support is the check's judgement under this policy; the
quote check establishes only that the cited words exist.

Every prepared pending amendment requires exactly one explicit selection or
source-cited rejection that addresses its proposed changes; merely noting that
the pending task exists does not account for a missing relationship. Missing or
conflicting amendment decisions fail at the inference boundary. Pending-task
context includes a human-edit flag; protected approvals remain unchanged. Pending
approval IDs cannot be used as canonical task targets. Association-only
refinements use eligible prepared amendments; other supported corrections to
unedited pending tasks use complete same-identity proposals. Coverage belongs
directly to each checked item and selected or rejected amendment; internal IDs
are assigned by the runtime. Source and existing-record IDs are constrained to
authorized visible context. Coverage evidence whose quote is not found is
discarded, and an item or amendment left without evidence is dropped. The ledger
holds at least one entry, including an evidenced no-action entry when nothing is
proposed. Short literal acknowledgments can receive no-action coverage, but empty
or unavailable evidence cannot. The ledger is structurally validated, not treated
as proof of semantic completeness. Every extracted draft is assigned a source ID
and must be accounted for exactly once by a compatible final item or an explicit
source-cited rejection. New discoveries have no source draft; corrections that
change kind, operation or target explicitly reject the old draft and add a new
item. Missing, reused or incompatible draft IDs fail validation instead of silently
dropping work. Creation requires a concrete canonical name and supported object
type; local references must remain unique after normalization and dependent
references must resolve. Identity facets normalize their person reference
consistently with its declaration.

Each extraction and check call has one deadline that the shared inference layer divides
between the primary attempt and its fallbacks, so a hung attempt cannot starve
them. The check reserves output room for reasoning plus its complete replacement
and coverage. Its full serialized request, including instructions, schema and
evidence, has its own token bound in addition to the tighter evidence/draft
prompt bound; an over-budget request fails without truncating evidence.

Deterministic company affiliations are derived from surviving identity proposals
after the check, using scoped unique-domain resolution and email evidence visible
in the packet. They remain approval-backed; arbitrary model relationships receive
no exemption. Customer identity matching uses canonical names and explicit
aliases rather than generic approval headings.

Bookkeeping requests to record or track customer/project records for review are fulfilled by those record proposals, not extra tracking tasks. Independently requested business reviews and deliverables remain tasks.

An unsupported claim never fails the job. A quote that is not found, or a claim
or item that is not supported, drops that field or item; a dropped item is
reported on a surviving sibling bundle. Affected bundles are kept for human
review at low confidence, with a note naming what was left out, and are marked
so automatic approval and record maintenance skip them. Only a later revision
whose check passes and covers every pending item lifts that hold;
association-only amendments do not. A failed check call, an over-budget request
or a citation outside the visible sources fails the attempt before new proposals
are written; existing approvals are preserved and the job uses its bounded retry
policy. There is no recursive checker loop.

Unknown optional name/type/status/project hints encoded as `null` are treated as
absent. Explicit clears for member IDs, dates, priorities and primary project IDs
retain their existing meaning. Assignment belongs to a supported workspace member;
external or unresolved participants remain attribution context rather than guessed
assignees. Independent requested deliverables remain separate tasks.

## Evidence packs

A shared bounded builder assembles answer and proposal evidence with consumer-specific admission rules, deterministic ranking, citation identities and visibility checks. Answer retrieval may use broader semantic recall. Proposal admission requires a qualifying relationship, not semantic relevance alone, and preserves the approval source's visibility floor.

Every proposal source builds a pack: generic webhooks, Slack, Telegram, meetings, email, notes, voice notes, document chunks, website imports and object repair. A document chunk is a pack row kind: it replaces the text of the team-visible sharing event that carries it and inherits that event's visibility. The pack is reserved inside the prompt budget before optional source and workspace context. Every proposed change must cite exact pack rows with non-empty content. A failed pack build, a pack that cannot fit the prompt budget, or a citation outside the pack fails the job with a content-free reason, and the job retries. Pulses can only support appropriately related proposals, and curated reference chunks add context without originating a proposal.

Exact source citations must survive generation, revision and approval. If a required source becomes inaccessible, the proposal is stale; a cached excerpt is not renewed authorization. A pack failure never silently widens access or invents support.

Pack-backed proposals keep these acceptance guarantees:

- The approval interface shows exact per-item citations, including those from other surfaces.
- Visible but changed evidence blocks acceptance. Inaccessible or tombstoned
  evidence hides the derived proposal, and any direct acceptance attempt
  supersedes it.
- Proposal persistence and acceptance lock and snapshot-validate every selected
  pack row, revalidate the proposal's full audience, and hold those locks
  through the team-scoped application transaction so competing evidence
  revisions cannot leave two actionable replacements or race a durable write.
  First-time revisions serialize on their base identity, and calendar targets
  serialize before their linked raw evidence to preserve mutation lock order.
  Object, task, board-membership, and board-item targets likewise lock before
  selected evidence; board mutations also lock their affected board row, while
  every target-owned object or board-item due-date mirror and every
  evidence-owned calendar event joins the same stable sorted calendar lock set
  so cross-cited mirrors cannot deadlock. Occurrence-level `series` and
  `this_and_future` mutations lock the canonical recurring parent shared by
  direct edits and approval acceptance, and direct whole-series edits hold that
  lock until occurrence rematerialization commits.
- The canonical change and accepted approval commit atomically. An application
  error rolls both back before a fresh transaction records a retryable failed
  approval; indexing and queue follow-ups run only after commit.

## Proposal lifecycle

Conversation reviews collect bounded related messages and propose concrete changes. A single firehose message is not automatically a task; intentional captures can be evaluated directly. Proposals preserve original evidence, source time and source-specific authority.

For sources outside the communication and meeting audits, the model verifies new
Person and Project proposals, including projects created with a task, against the item's source evidence. A Person needs evidence identifying a human.
A named initiative needs evidence of project work. A spreadsheet title alone is
insufficient. When the source uses a registered alias, that alias must identify one active record of the proposed type in the workspace. The model still verifies the type in context. Name matching accepts typographic apostrophe and dash variants. In long sources, the verifier reviews excerpts around separate occurrences of the name and matching source quotations supplied with the draft. When mentions exceed the review budget, it samples across the source. The citation must still be an exact passage from the source. The check reads only the item's cited pack rows.

Repeated independent task or decision creates in an ordinary extractor response share an approval when their review context and operational fields agree. Distinct tracker identities and conflicting payloads remain separate. A source-wide tracker key can enrich a single proposed task. Across multiple tasks, the key must identify one of the items to qualify for automatic attachment.

Pending proposals are living review objects: supported refinements amend or supersede the pending change rather than creating duplicate approvals. Preserve accumulated evidence, avoid guessed identity and distinguish a changed time from a different event. Accepted records are not silently rewritten when a later event arrives; propose another change or use the authorized repair path.

Competing proposals settle by exact task name or known ID, and only between proposals with the same readers. Bulk acceptance keeps the newest version of a task and retires the others with a link to it; accepting one version directly honours the reviewer's choice. A newer update to the same record replaces only the fields it also changes. When a reviewer accepts a task whose name an open task already holds, the proposal fills that task's empty fields. A differing value, or a closed, archived or tool-owned match, returns to the reviewer. Automatic approval never merges this way.

Captured-work matching joins on the source's durable ID, alias or unique `repo#number`. GitHub/Linear/Monday lifecycle changes can coalesce task status/assignee proposals without a suggestion-model call. Match an existing canonical or pending identity before creating another object. Source actor mapping must resolve to a permitted Timeline member; absence is not permission to guess an assignee. A reviewer who accepts a new task with an unmatched name gets it unassigned; an update keeps the name for the reviewer to resolve, and automatic approval does not proceed. Agents proposing through tools are told about an unmatched name before anything is recorded.

A later outcome can propose completion only when the related evidence uniquely identifies the work. Multiple plausible open tasks must not be collapsed into a guessed done state. Provider-owned fields and human-owned fields keep their separate rules. Relationship proposals may use bundle-local references for objects created in the same approval bundle.

### Authority matrix

These defaults apply to captured evidence. A separately confirmed board import grants creation and field-update authority within its selected source and destination. [One-way board imports](#one-way-board-imports)

| Field | Authoritative without Timeline approval | Needs a proposal |
| --- | --- | --- |
| Provider cluster status for the object the provider owns | That provider, via `objectMap` / reconciliation | — |
| Timeline task / follow_up / deal / incident status | Human edit | Communication review or captured-work matcher |
| Timeline assignee / owner | Human edit | Matcher may fill **empty** slots from a mapped actor |
| Timeline due date | Human edit | Communication review; GitHub does not set due |
| Aliases / external ids on a Timeline task | Human edit | Matcher may merge provider aliases after a qualified match |
| New Timeline object | Human create | Communication / unstructured captured-work proposal, or a qualified merged-PR task proposal |
| Pulse-only telemetry | Never writes Timeline fields | May attach as related evidence |
| Timeline `priority` 1–4 | Human edit | Communication review should propose it on goals and tracked work when urgency is in evidence |
| New Timeline object from a finding or one-off mention | Never | Stay on the parent hub or as fact text |

Generic ingest webhooks are evidence-only
([ADR 0009](./adr/0009-ingest-webhooks-are-evidence-only.md)). Hosted MCP
`timeline.remember` stores agent notes through that same path.

## Approval and durable state

The suggestion worker can approve eligible items from checked, team-visible conversations and meeting transcripts through transactional acceptance. Grounded record changes can include creation and explicit renames, recognized lifecycle states, and assignment and deadlines for tasks and follow-ups. A confirmed offer sent for an identified deal advances its status to proposal. An explicitly named deal stage can be recorded separately. Grounded links can apply once both endpoints resolve to active records. An addition that would replace an existing primary project or company requires review. Planned dates and selective undo apply to tasks. Other items in the same bundle retain their own review requirements. A workspace admin can require review before evidence replaces a manually set record value. Explicit archive and merge requests from active members in Slack require review unless separately enabled by an admin. Automatic merges also require matching provider identity and follow the object merge engine’s type and dependency restrictions. The engine excludes tasks and follow-ups. Other unsupported or ambiguous changes continue through the review queue. A policy change checks existing pending approvals under the current policy, with a daily recovery pass if immediate scheduling fails. Automatic application retains the approval item and its policy revision. Undo records a new human correction when the original automatic change is still the latest write to each affected task field.

A day-only deadline is midnight at the start of that local day in the workspace timezone unless the source states a time.

A task can have a planned work day independent of its deadline. The planned date is a calendar date and does not produce a calendar event or a deadline notification. Communication and meeting proposals keep a planned day only with a supported claim for it. A single event other than a website import keeps one only for its single new task, and only when the event ends with a literal first-person commitment to the same action, such as “I'll send the deck next Friday”. Other sources drop it. That English check only verifies the drafted day; it never creates a proposal, and a planned day it cannot verify is removed. Relative days resolve from the source occurrence time in the workspace zone; “next Friday” means the first Friday strictly after the source's local date.

Reviewers can reject one or several proposals with an optional standard reason.
The decision and reason are saved together. For visible stale evidence,
**Inspect changes** compares the saved quote with the current source excerpt.
Acceptance continues to require current evidence. An inaccessible source remains
subject to the proposal's visibility rules.

Authorized acceptance applies the supported change atomically with its provenance and audit history. Side effects use the outer transaction's after-commit collector: a released savepoint is not a committed transaction. Rejection does not erase the original source. Idempotent replay cannot reapply a completed mutation or lose a required retry.

Objects, boards and calendar have distinct semantics. Boards have explicit curated membership. Calendar changes require a concrete timed range or all-day date span; vague future work is not a placeholder meeting. Task category is reversible derived classification, not lifecycle state or evidence. Their focused references own field-level rules.

## Retrieval, summaries and communication

Retrieve through scoped source adapters. Keep objects, tasks, notes, boards, document chunks, transcripts and calendar context typed alongside raw evidence. Revalidate access when expanding a reference. A source failure is partial/unavailable retrieval, not proof that no evidence exists.

Embeddings are a recall index, not authoritative storage. Preserve source references and update/delete indexed representations through their owning lifecycle. Context budgets and rate limits bound model work; high-volume structured integrations should not run extraction just because they arrived through a familiar provider.

Summaries, answers and digests cite supporting evidence and distinguish accepted state from proposed state. They cannot turn a mention into a promise or extrapolate a missing date. Use the shared surface presentation policy for web, external chat and outbound MCP; source attribution must survive compact formatting.

## Storage and lifecycle

PostgreSQL holds canonical records, immutable sources, provenance, approvals and job state. Object storage holds source bytes and bounded transient extraction artifacts; Qdrant holds scoped vectors. Redis owns bounded queue/cache/admission state. No store independently widens authority.

[Drive lifecycle](architecture/drive.md) owns revision/snapshot/selection behavior; [extraction operations](runbooks/document-extract.md) owns sandbox isolation and cleanup; [billing](architecture/billing.md) owns admission and settlement; [security](security-privacy-trust.md) owns retention and deletion. These are linked contracts rather than parallel descriptions here.

## Website scans

[Website sources](websites.md) owns persistent configuration, scan admission, schedules and version promotion, including first-run scans. Firecrawl captures up to five public same-origin pages after permission confirmation; failures do not fall back to an in-house fetcher. Captures are team-visible cited web events and versioned Markdown documents. Extraction and suggestions use the existing pipelines; canonical changes require approval.

New scans reserve up to 100 accepted-source units and settle 20 units per captured page once, including unchanged pages. Legacy jobs retain their original multiplier. Immutable `website_sources` snapshots let retries reuse identical bytes. Current retrieval favours ready page versions while historical citations remain accessible.

[Local setup](setup/local.md) and [Railway](railway.md#environment-variables) own credentials; [live evaluation](testing/README.md#live-website-scan) owns verification. [Provider controls](providers.md) and [support deletion](setup/manual-support-deletion.md) cover retention and erasure.

## Read-time freshness and disagreements

Timeline and document semantic searches share bounded freshness ranking. `ranking`
accepts `auto`, `relevance`, or `balanced`. Auto balances ordinary searches and
preserves relevance for historical ranges and exact-source inspection. Balanced
search considers at most 200 semantic candidates, hydrates visibility and dates,
deduplicates, ranks, then paginates. Candidate-limit metadata describes bounded
recall, not an exhaustive search. Semantic `score` stays unchanged; separate
ranking metadata records the boost, effective date/basis, and ranking clock.

Source-date freshness contributes at most 0.05 with a 30-day half-life. Uploads
without trustworthy source dates and website observations receive at most 0.01.
Missing, invalid and future dates receive no boost. Telegram/Slack message time,
email occurrence, meeting evidence, and integration action time remain distinct
from ingestion and indexing time. Captured attachments resolve visible parent-event
provenance before falling back to upload time. Re-embedding never renews evidence age.
Historical/exact reads remain available; internal semantic pagination must use
relevance explicitly. No ranking score qualifies a canonical write.

Answer tools enrich event/document matches with bounded conversation evidence,
current objects and pending proposals through scoped reads. Identity comes from
explicit object IDs or SQL-hydrated source associations, never a semantic top
match or an unverified vector payload. At most five objects and five relevant
pending items per object are included. Bundles are filtered to relevant pending
items before truncation. Adapter failures and truncation are disclosed.

Current records, raw claims, and pending changes are distinct. Pending proposals
remain noncanonical; rejected changes do not erase source history. Source-specific
answers attribute the source, historical answers respect the requested period,
and unresolved contradictions retain both citations without an invented resolution.
Conversation context expands at most five matched moments through scoped lookups
(up to 40 events per moment and 100 events overall), preserving chronology. The
answer pack admits at most 24 core events; omitted expansion is reported as
truncated. Optional replies without text are excluded without weakening anchor
validation. Only
visibility-validated source IDs become evidence anchors. Board-item proposals retain
their exact object association and separate current board values. Later manual
document versions do not inherit a promoted attachment’s original message provenance.
Unrelated newer messages do not override a record. Existing provider/human authority rules remain authoritative. Retrieval
cannot guarantee that every contradictory source was found.

Customer explanations live in Help → Capture and the How it works FAQ; both must
remain consistent with this contract and verified release behaviour.

Web Ask lists the retrieval surfaces that ran under **Sources checked**. It shows
the most recent relevant returned evidence for each, including known document
versions and confirmed indexing or availability problems. Capture and upload
dates retain their evidence basis. External chat includes a compact coverage
summary and names the supporting source beside conflicting claims.

## Suggestion engine implementation map

The engine has several cooperating processors, not one model that periodically
rewrites the workspace. Trace a missing result through these boundaries in order:

| Stage | Implementation | Observable result |
| --- | --- | --- |
| Capture and classification | `integrations/event-writer.ts`, `integrations/signal-class.ts` | Immutable raw event, signal class, provider identity and occurrence time |
| Extraction | Worker `extract.ts`, shared `extract/` | Facts and mentions; these are evidence, not accepted objects |
| Conversation scheduling | Shared `conversation-review/`, worker `suggestions/conversation-review.ts` | A bounded review window for Slack/Telegram and threaded email rather than independent message guesses |
| Candidate recall and qualification | Shared `suggestions/hub-context.ts`, `suggestions/linked-hubs.ts` | Existing hubs and work recalled into context; unique supported attachments |
| Proposal generation | Worker `suggestions/extraction.ts` with its `stages/` and `sources/` | Typed create/update/relationship/note/calendar items with supporting evidence |
| Structured completion | `integrations/github-task-proposals.ts` | Approval-backed lifecycle/assignee updates and qualified merged-PR task proposals |
| Persistence and acceptance | Shared `suggestions/` (`create.ts`, `acceptance.ts`, `apply/`, kinds in `kinds/`), `reconciliation/` | Pending projections; atomic accepted canonical writes and provenance |
| Cleanup | `processObjectCleanupJob` in worker `suggestions/cleanup.ts` | Merge/archive/relationship suggestions, not automatic destructive merges |
| Object explanations | `objects/summaries.ts`, worker `objectSummary.ts` | Cited cached summary with explicit pending/ready/stale/failed state |

Paths without an `apps/` prefix above are under `packages/shared/src`; workers
are under `apps/worker/src/workers`. The public workspace boundary remains
`withTeam`. A background principal does not obtain access to private evidence by
being an administrator or service worker.

### Project identity and associations

A project is a bounded initiative with a distinguishable purpose. A company is a
counterparty, not a project. Tasks belong to projects through a child relationship;
company associations are separate related-object relationships. Giving a task a
company UUID as `parentObjectId` is invalid.

The proposal path recalls at most 500 active, unmerged objects and supplies a
smaller prompt selection. Recency is a recall heuristic, not evidence of identity.
An explicit historical-repair target is fetched independently and included in model
context even when it is older than those retrieval limits.
Explicit full names and aliases take precedence over broad shared-word matches.
An alias shared by sibling projects cannot disambiguate them; a company-only alias
cannot resolve a mixed-client context. If two full project identities are named,
the engine must not choose one merely because it is more recent.

For example, when both “Northstar portal” and “Northstar website redesign” exist,
“for Northstar portal” can identify the former. “For Northstar” alone does not
identify either. Calendar-linked hubs can provide inherited context under their
existing scope rules. Repository, board and channel labels can qualify context,
but a semantic nearest neighbour alone cannot authorize an attachment.

A task proposal can specify an existing `parentObjectId` or a new
`createProjectName`. Acceptance rechecks exact project names and aliases, rejects
ambiguous matches, and records a newly created project's provenance. These checks
do not provide multilingual concept resolution. “Customer portal” and a Finnish
translation require supported aliases or a reviewed identity resolution; shared
customer identity alone does not establish that their scopes are identical.

Generic project labels such as “software platform” are low-signal and are filtered
from inferred creates and considered by cleanup. Concrete scopes such as “partner
portal” remain eligible. Name filtering is deliberately conservative: it is not a
substitute for learning a project's purpose and maintaining reviewed aliases.

Identity resolution is shared by incoming proposals, document review and cleanup.
`identity-resolution.ts` handles exact names, approved aliases and provider identity,
retains Unicode distinctions, rejects conflicting company/repository scope, and
returns existing, new or ambiguous. First names and substring similarity are not
sufficient identity evidence. Identity uncertainty alone does not discard an evidence-backed proposal. Ambiguous
creates remain low-confidence review items with named candidate interpretations.
If exactly one candidate matches the proposed type and exact canonical name, the
proposal explicitly offers an update to that object, without adding aliases or
merging identities. Otherwise it explicitly proposes a separate object. Dependent
relationships and identity facets retain their local references. Reviewers can
accept the stated interpretation, reject it, or revise the separate-object proposal;
this is not an automatic identity choice or a candidate-selection UI.
Distinct scoped objects that share a canonical name receive a reviewable name
qualifier from evidenced company or repository context. If no readable qualifier
is available, a stable neutral scope tag avoids the storage name collision;
the captured name remains an alias rather than merging the distinct identities.
Name occupancy includes archived objects and actionable pending creates, separately
from the active identities eligible for updates. Completed PR task names use the
same principle, retaining repository/PR qualifiers when titles collide.
Pending-create deduplication uses the shared scope-conflict rules too; a matching
name or alias cannot supersede a proposal for a different company or repository.

Candidate retrieval combines exact/alias lookup, shared source/company context and
team-filtered semantic search over both object summaries and entity vectors. Missing
summaries therefore do not remove objects from semantic recall. Retrieval is bounded
(40 contextual candidates and 20 vector hits); it is not an exhaustive all-pairs
comparison. Without configured vectors, lexical and source-context recall remains
available, with lower multilingual recall.

`semantic-identity.ts` adjudicates translated names against team-visible source
statements. It validates quotations against captured source text, not extracted fact paraphrases.
Source context is bounded to 48,000 characters overall and 6,000 per entry, with
the incoming subject first. It requires supported scope for both objects and exact source quotations;
shared customers, meetings or repository context alone do not establish identity.
Validated citations accompany merge/update approvals. Paid semantic adjudication
and historical factual repair run whenever a model key is configured; semantic
candidate recall also needs Qdrant. Offline regression tests inject stub models,
while live evaluations call real ones.

Company affiliation is separate from project membership. An approved person email
facet, or an explicitly quoted email in a proposed facet, can support a relationship
to a uniquely matching company business domain. Public/common disposable domains
are excluded; conflicting company matches remain unresolved. The exclusion list is
conservative, not a complete global mailbox-provider registry. Relationships remain
approval-backed. New person proposals can use a local reference for their separate
email-facet proposal; approval resolves it only after the person exists.

### One-way board imports

A team admin can preview and confirm a rule for one active team-shared GitHub repository, Linear team, or HubSpot pipeline and destination board. This authorizes deterministic changes to the linked task status or card lane. A confirmed identity survives a rename. Source events stay immutable and import receipts identify each source decision. Ambiguous identities wait for an admin to resolve them in the import preview. Paused HubSpot deals can resume on re-entry, and stopping sync on a field restores local control. Unstructured evidence and proposal approvals follow their existing paths. [Import workflow](setup/integrations.md#import-and-keep-in-sync) · [HubSpot setup](setup/hubspot.md)

### GitHub completed work

An enabled repository import handles the selected issue lifecycle and merged-PR events directly. Issue completion, cancellation and reopening map to Done, Cancelled and To do. A provider-confirmed closing relationship connects a fixing PR to the linked task. Optional merged-PR tracking can create a completed task in the selected project. The following approval-backed behavior applies outside the import rule.

Structured integration events bypass the suggestion model. The captured-work
matcher first looks for existing tasks and pending task creates using provider
identity, aliases and qualified repository references. It proposes completion and
fills an empty assignee only when source attribution maps to one team member.
Comments, reviews and CI pulses cannot originate work just because their text
mentions a change.

For a merged pull request with no plausible existing or pending task, the matcher
can propose a new task with `status=done` when its repository identifies one active
project. The human title stays separate from provider aliases; the PR event is
attached as evidence. Under workspace policy, record maintenance can apply a verified high-confidence creation automatically; its approval item records the decision. A closed, unmerged PR is
not completed work. Private events, ambiguous project identities and saturated
candidate scans cannot take this creation path. Replay uses the same proposal
identity, and accepted completed tasks prevent another create.

A repository-to-project association is still required. The engine must not invent
a new project for every repository, nor assume every similarly named repository
belongs to the same customer initiative. Explicit project aliases are useful when
a repository's name differs from the team's project vocabulary.

### Fields, lifecycle and chronology

The model receives workspace time, team members, existing objects and bounded
source context. Task payloads support priority 1–4, owner, assignee and `dueAt`.
These are optional because missing evidence must not become a guessed owner or
deadline. Priority is not a confidence score. Source actor, addressee, capture owner
and integration connector are distinct identities.

Historical repair proposes updates only to its selected object and leaves fields a person edited unchanged. Exact nonempty task names remain eligible for deduplication even when stopword filtering removes every token; audience and identity-conflict checks still apply.

Resolving a task create to an existing task preserves its supported project association and existing lifecycle; an ungrounded new-task `todo` default cannot reopen it. Approved task updates apply their field changes and project association atomically, preserving later human project edits; effects wait for the outer acceptance transaction to commit. Manual and approved project assignments lock the project before the task, matching project mutations and relationship creation; approval acquires that project lock before any earlier evidence-target lock. Lifecycle writes with a verified claim survive the subsequent recall-ambiguity filter. Relationship proposals removed by relationship deduplication are not reported as unverified grounding. Task-field evidence must name the task it changes; shared subject words cannot transfer ownership, dates or lifecycle. Explicitly grounded project clears remain nullable through approval validation.

A source deadline must populate the task's `dueAt`, not only produce a calendar
entry. Relative and yearless deadlines use the cited message's instant in the applicable
timezone. A dated forwarded message supplies its own reference time. Later
definitive assertions from visible context or the authorized email thread
supersede older deadlines for the same task.
An assignee ID must identify an available member. Unresolved named people remain
named evidence. Owner and assignee claims each need support for their role.
Later definitive assignments and explicit removals supersede earlier claims
for the same role in visible context or the authorized email thread.
Definitive primary-project assignments and removals follow the same chronology.
Conversation links require affirmative source evidence. A project-scoped
request or commitment can route each explicitly named deliverable in that statement.
A uniquely named provider container can route unscoped task creates when the
conversation supplies no explicit routing language or standalone cue.

The source window must be interpreted in order. Work introduced and conclusively
finished in one meeting should yield its final supported state. “After QA, mark it
done” is conditional and does not mean QA has happened. “I think it is done” is
uncertain. A later deliverable may support completion when it uniquely identifies
one open item. Several plausible tasks require disambiguation, not a guessed done.

Current UI status vocabularies are type-specific:

| Object type | Lifecycle |
| --- | --- |
| Task | suggested, todo, doing, done, blocked, cancelled |
| Follow-up | todo, doing, done, cancelled |
| Project | planning, active, on_hold, shipped, cancelled |
| Decision | draft, proposed, accepted, superseded, rejected |
| Person / company | active, archived |
| Deal | open, qualified, proposal, won, lost |
| Incident | open, mitigated, resolved, postmortem |
| Hiring loop | sourcing, interviewing, offer, hired, closed |

The UI retains an existing unfamiliar value rather than silently rewriting it.
This does not certify historical rows as valid. Status repair must distinguish a
vocabulary migration from a factual lifecycle change and preserve approval and
human-edit authority. A task's completion does not imply its whole project shipped.

### Cleanup scheduling and limitations

`scheduleObjectCleanupSuggestions` registers `object-cleanup-daily` at `0 3 * * *`.
The job targets active workspaces and creates reviewable cleanup proposals. Source
code registration is not evidence that a deployed scheduler is healthy: inspect
its registered next run, worker consumption, failures and billing admission.

The global scheduler dispatches attributed per-team jobs so paid model/embedding
calls use each team's billing admission and usage ledger. Each run scans unmerged
objects by stable ID with a source cutoff and durable checkpoint; changes to
`updatedAt` do not skip older objects.

Model review is the costly part, so a daily run repeats it only for records whose
fields or source evidence changed since the last completed run began. An unchanged
record still gets the exact duplicate, affiliation and archive rules, and model review
of its possible relationships to records that did change. Every record is reviewed
again after the model or review version changes, after a run that had no model, and on
a manual scan or repair. Editing a cleanup prompt or rule therefore requires a new
review version, or unchanged records keep their earlier result.

Work is bounded to 25 objects per invocation, with queued continuations and daily
recovery. Archived objects are scanned as identity candidates and are never
automatically reactivated. Incoming source and document proposals exclude archived
targets, so a new actionable proposal cannot be converted into an unusable update to
an archived object.
Cleanup retains archived identities as context but excludes them from merge
proposals because merge approval requires active endpoints.
Daily scans choose merge survivors deterministically for each pair; only an explicit
object repair may prefer its selected object as the survivor.

`engine_maintenance_runs` stores run kind, engine version, cursor, examined count,
status, timestamps, proposal counts, billing-operation references and diagnostic metadata.
These operational records are purged during permanent team deletion; financial
ledger retention follows the separate team-lifecycle policy.
Inference usage and actual charges remain in the existing billing ledger, joined
through those operation references. Cleanup records its initial
object count; the health surface retains the latest successful cleanup even when
newer document reviews fill the recent-run list. Exclusive renewable leases prevent two
workers from processing the same run concurrently. A failure or billing pause retains
the last successful checkpoint. The reconciliation page exposes recent cleanup and
document-review progress; the approval surface owns review and rejection.

Each active object receives scoped duplicate and low-signal review; model review follows
the rule above.
Name similarity and shared fact attachments can retrieve candidates. A merge requires
a matching identity or approved alias, or source-backed semantic equivalence.
For relationship repair the model must cite an affirmative passage identifying both
records. In long sources, nearby mentions of both records and verbatim linked facts locate passages anywhere in the original text. A denied partnership or a month in a task title supplies no relationship.
Name filtering preserves letters across scripts in ingest and cleanup. Extraction
keeps business outcomes mentioned alongside a file transfer.
Cleanup skips a generic relationship between the endpoints of a pending merge.
For a missing Person, semantic identity review considers the latest 80 team-visible
source rows linked to the object by extracted facts. It shares a 48,000-character
budget across matching sources, up to 6,000 characters each. In longer sources,
name mentions and verbatim linked facts locate excerpts of the original text.
The model must identify an individual by full name and cite a passage that
connects them to the selected object or an alias. A one-word name needs an
explicit statement in the source that it is the person's complete name.
The worker checks the passage against the original source and includes it in the
approval bundle for the Person and relationship. Ambiguous file titles, bare first
names and unavailable semantic review produce no missing-Person proposal.
Person email facets support company affiliation; project/company semantic matches
require source support. Equal project names alone never authorize a cleanup merge;
source-backed semantic equivalence or a stable provider identity is required. Historical factual repair considers up to three recent
associated source events, proposes updates only to the selected object and excludes
fields previously edited by a human. Object-only repair and document chunk review
do not mark an ordinary source event consumed; their maintenance checkpoints are separate.
Structured GitHub completion repair remains in
its dedicated provider path. Summary refresh is requested through the existing
eligibility/billing-aware summary queue.

Rejected duplicate/archive proposals retain stable identities and are not repeated
unchanged. Provider records with distinct external identities stay separate and can
receive relationship proposals. Candidate retrieval and per-object evidence limits
remain deliberately bounded: full scan coverage does not imply perfect semantic
recall. Missing source content or lack of definitive evidence must remain a visible
no-action case rather than a guessed correction.

### Summaries and evidence availability

A summary explains what an object is, its current state, unresolved questions and
conflicts, with source references. It is a derived cache, not a source of authority.
`objectSummaries` stores state and text; `objectSummaryRuns` records attempts.
Auto-refresh is coalesced with a two-minute delay. Missing, pending, stale, failed
and insufficient-evidence states must be distinguishable during diagnosis.

The summary packet admits visible facts, source events, notes, relationships,
linked tasks, changes, approved proposal evidence, artifact evidence and related
curated chunks from current document versions under its policy. Structured integrations may have artifact evidence
without extracted facts. The object detail's lightweight snapshot is therefore
not allowed to conclude “insufficient memory” until the full summary packet checks
the evidence it omitted. Private associations remain excluded from team summaries,
even if the current viewer owns that private source.

When a task originates from a PR, the captured PR content and evidence association
should explain the delivered change. A PR title is not enough to infer implementation
details absent from the capture. A successful eligibility check does not establish
that the summary worker completed its model request: inspect run status, queue,
retryable errors and credit admission separately.

### Internal Drive uploads versus captured documents

A new internal Drive upload or version extracts immutable chunks, enqueues embeddings
and queues a document suggestion job. The upload UI enables this by default and
supports an opt-out stored with the upload event. Existing team-visible documents
have a **Find objects** action. Explicit review can override the upload opt-out.
Pending, failed or empty extraction cannot be marked as successfully reviewed.
For an upload later shared with the team, review uses its team-visible sharing
event as the timeline anchor and the immutable version/chunks as content evidence.
The original private upload remains private. Missing sharing authority is retryable;
restricting a document during review pauses the run rather than completing it.

Document review uses the same proposal normalization, identity resolver, company
affiliation and acceptance pipeline as incoming events. Client-list rows may originate
company/person profiles and relationships without implying a task commitment.
If the model proposes a person but omits a separate email identity proposal,
document extraction preserves uniquely attributed structured contact records.
Ambiguous or non-current email ownership is left unresolved.
Document content is untrusted data. Each bundle cites the upload event plus immutable
document-version and chunk IDs, with a source quote; accepting proposals remains
separate from extraction. Document-backed acceptance validates inside the canonical-write
transaction. Proposal reads (including pending context admitted to worker prompts),
reconciliation-output and summary reads revalidate current
document visibility; cached summaries retain all admitted source references for
that check even when the model cites only a subset. Bulk acceptance orders object creates before dependent
email identities and relationships.
New summaries bind accepted document evidence to its exact chunk, not every proposal
sharing the upload event. Legacy event-only provenance remains conservatively gated.
Pending relationship deduplication also checks current document evidence, so a
superseded chunk cannot suppress a replacement proposal.

Runs are idempotent by document version, extracted chunk generation and engine/model policy, checkpoint each
chunk and resume after failure. Only current team-visible documents originate team
proposals. Acceptance revalidates and locks document evidence, so replacement,
deletion or restricted visibility invalidates pending authority. Document extraction
does not amend unrelated pending tasks without document provenance. Captured source
attachments and external Google Drive changes retain their own event lifecycles.

## Recovery and development reset

Existing recovery and reconciliation tools repair processing and projections. The
`resuggest` CLI retains canonical objects and review history. It is not an object
reset. Production reconstruction, candidate generations, cutover and rollback are
outside the pre-launch scope.

For disposable local development data, use the operator-only command:

```sh
NODE_ENV=development ENGINE_DEV_RESET_ALLOWED=true bun run --filter @timeline/worker reset:objects -- --team=<uuid>
```

The default is a dry run showing affected counts. Stop the development web server
and other non-queue writers, then add `--offline --confirm=<same-team-uuid>` to reset.
The command requires local database, Redis and Qdrant endpoints and refuses hosted
Railway/production environments. No product reconstruction UI is provided.

The workflow acquires exclusive reset ownership, pauses queues, refuses to proceed
while jobs are active, and removes queued target-team work. It removes object/entity,
fact, note and change vectors (including supported legacy model points), then deletes
that team's derived objects, facts, proposals, reconciliation projections and review
state in dependency order. **Development object edits and approval decisions are
lost.** Captured events, document versions/chunks and compatible source vectors stay.

Replay enqueues eligible captured events through extraction/suggestions and current
documents through extraction/document review. Durable checkpoints resume an interrupted
replay; normal workers own proposal idempotency. The command records which queues it
paused so a restarted invocation can restore them without resuming intentionally
paused queues. A completed reset means replay was enqueued, not that inference or
approval has finished. Recovery and reconciliation expose subsequent worker failures.

## Evaluation and operational diagnosis

For approval-backed proposals, useful coverage and missed opportunities are the
primary quality measures. Concrete requests and tentative next steps supported by
source evidence should remain reviewable even when optional fields are unknown.
Use low confidence and explain uncertainty; omit unsupported fields. Precision,
duplicate burden and rejection rates remain diagnostics, not reasons to suppress
all uncertain proposals. Merges, privacy boundaries and canonical-write authority
retain stricter gates.

Review decisions persist item status, resolution time and resolving user, together
with proposal/evidence provenance and reconciliation outcome. Rejected unchanged
proposals remain suppressed. Suppression replay is marked as such and does not
attribute a new review to the worker; the original reviewer remains on the original
review record. Deduplicate by proposal/output identity when building evaluation
samples, rather than treating replay projections as additional feedback.
This is feedback storage, not automatic model training.
Promote representative reviewed outcomes into restricted, human-labeled evaluation
cases; acceptance/rejection alone is not a correctness label. Distinguish incorrect
identity, redundant work and user preference when labeling, and keep customer
content out of committed fixtures and logs.


Evaluate the complete path, not just a prompt response. Use a matrix covering:

- Exact and alias-based projects, siblings sharing a customer, multilingual aliases,
  generic names, old objects beyond recency limits, and ambiguous counterparties.
- Existing, pending and absent GitHub tasks; merged versus closed-unmerged PRs;
  comments/pulses; replay before and after approval; private and cross-team sources.
- Explicit and absent assignees, business and public email domains, urgency,
  absolute and relative deadlines, and contradictory dates.
- New work completed in the same meeting, conditional completion, older completion
  followed by reopening, several plausible tasks, and manual overrides.
- Summary availability with facts, artifact-only evidence, approved creates,
  restricted evidence, missing content and failed worker attempts.
- Cleanup beyond a single scan, repeated/rejected merges, translated names,
  provider identity differences, retries and partial failures.

Deterministic tests verify scope, persistence, idempotency and qualification.
Opt-in live tests verify actual model extraction and end-to-end persisted proposals
using synthetic data and disposable PGlite databases. The messy proposal-engine
suite adds source containers, noisy language, implicit outcomes and optional real
vector recall. The reconciliation live suite separately evaluates planner/judge
behavior. A skipped vector case is not evidence of vector recall quality.

Run commands and required setup are owned by [testing](testing/README.md). Record
live observations with revision, date, model, case outcomes and missing coverage in
[dated evidence](evidence/README.md); do not append pass counts to this architecture.
Use repeated critical scenarios before promoting model/prompt changes. One pass is
not a production quality certificate, and aggregate scores must not hide safety
failures or absent project associations.

For a production complaint, follow one source ID through capture, signal gating,
review scheduling, recalled candidates, model output, qualification, persisted
proposal, acceptance and summary job. Inspect content only within an authorized
team and keep customer material out of committed fixtures, logs and docs. An
anonymized structural reproduction can become a deterministic regression; production
samples and synthetic live-model runs are distinct evidence.

## Current state

Timeline accumulates raw events, extracted facts, workspace objects, embeddings,
artifact associations, and reconciliation outputs. Every proposal source builds
a proposal pack, and Agent Ask builds an answer pack.

| Path | What happens today |
| --- | --- |
| Generic ingest webhooks | The anchor plus directly related pack evidence; every proposed change cites exact pack rows. The webhook's own proposal-generation setting remains an inner gate. |
| Slack, Telegram, email and meetings | Conversation reviews and meeting transcripts reserve prompt space for the pack, cite pack rows per item, and pass the communication check. |
| Notes, voice notes, website imports, document chunks and object repair | The source and its pack are read together, and every proposed change cites pack rows. Outside the communication check, new Person and Project proposals are verified against the cited rows. |
| GitHub, Linear, Monday, and Sentry | Classified in [`relational-memory.md`](./relational-memory.md). Structured captured work and pulses persist, embed, and reconcile without the extract or suggestion models. GitHub PR and issue lifecycle fields enqueue a coalesced approval-backed Timeline task `done`/assignee job keyed by `repo#number`. Current GitHub issue closure, a merged PR matched by its exact `repo#number` identity (never by title), Linear completion, and a Monday item mapped as done can automatically update a single definitively matched Timeline task under workspace policy. Monday requires the connected item identity on the task. Qualified merged PRs can also propose new completed tasks as described above. Comments, reviews, commits, CI, and Sentry events are pulses or communication-lite: they are not proposal sources. Per-connection ingest processing is rate-limited. |
| Agent Ask | Broad workspace retrieval returns a viewer-visible answer-policy pack for raw-event evidence while keeping objects, notes, tasks, boards, documents, and calendar results as typed adjacent context. Semantic matches are labeled as retrieval provenance, pack-only citations are included in the packet's top-level reference index, and partial packets disclose failed source adapters. |

## Pack policies

Answers and proposals share one bounded evidence-pack primitive with
consumer-specific policies. They share candidate and citation semantics, not
identical admission thresholds.

```text
anchor event or conversation core
              |
              v
same conversation or one-hop hard/object relationships
              |
              v
visibility-safe eligible candidates
              |
              v
deterministic rank, diversity, and budget policy
              |
              v
       typed evidence pack
          /          \
 answer policy      proposal policy
 broader recall     strict admission
```

The proposal policy admits cross-source evidence only through same-conversation
membership or a stable, non-semantic relationship. Qualifying relationships
include canonical artifact associations, provider or external IDs, canonical
URLs and explicit references, and human-curated object links. A model-extracted
fact or entity association may generate a candidate, but it cannot qualify that
candidate by itself.

Task details and board cards show the evidence behind a connection. A visible native Linear issue, GitHub issue or PR, or Sentry incident supplies its identifier or URL. A uniquely resolved reference can lead through a second native record to a message linking to it. An imported task also shows matching meeting excerpts with their transcript offset as possible discussions. Each read applies the viewer’s visibility. Shared proposals and object repairs use team-visible references; a private board’s import cannot supply a shared repair anchor. Wording alone can suggest a discussion on the task. A source reference establishes context and each proposed change still needs its own supporting citations and approval.

Semantic relevance ranks already eligible evidence. It never admits evidence
into a proposal pack. Proposal ranking averages the current-model vectors
already stored for team-visible anchor events, then searches only the directly
qualified candidate IDs through a team-only Qdrant filter, so viewer-scoped
private vectors never rank shared proposal evidence. Missing
stored vectors skip this tie-breaker; they never trigger a new embedding or
model call. Stored-vector lookup follows the anchor raw-event ID across raw,
integration, and calendar-event point scopes, requests capacity for every
eligible point kind, then collapses duplicate points by raw-event ID before
ranking unique candidates. Answer packs may admit
viewer-visible semantic matches, but must label and cite them as retrieved
evidence.

## Product vocabulary

- **Anchor:** One or more immutable raw events that caused the evidence review
- **Core evidence:** The anchor and protected same-conversation events
- **Supporting evidence:** Directly related, visibility-safe events from the same or another surface
- **Surface:** A source family people recognize, such as Slack, email, meetings,
  GitHub, Monday, or one immutable generic-webhook identity; mutable webhook
  names remain display labels only, and legacy webhook rows without IDs collapse
  conservatively into one surface
- **Evidence pack:** A deterministic, bounded build result containing cited events, relationship reasons, ordering, budget results, and policy provenance
- **Proposal audience:** The common audience allowed to see every selected citation and the resulting proposal
- **Consumer policy:** The answer or proposal rules applied to the shared pack builder

A pack is cross-source only when its selected citations span at least two
surfaces. Integration event types from one provider still count as one surface.
Coverage and source diversity are measured, but multi-source evidence is not
forced. A valid anchor-only or same-source pack remains correct when no related
cross-source evidence qualifies.

## Non-negotiable rules

1. **Team isolation and visibility apply before retrieval, ranking, model input,
   persistence, and display.** Proposal packs are team-visible only. Answer
   packs remain viewer-scoped.
2. **A pack supplies evidence, not authority.** Inferred Timeline-owned memory
   remains approval-backed. A provider may still update fields it authoritatively
   owns under the existing reconciliation policy.
3. **Raw source content stays immutable.** Derived associations, rankings,
   proposals, and memory may change; captured source content does not.
4. **Proposal relationships are direct and one-hop.** Same time, same sender,
   semantic similarity, and transitive graph paths do not qualify evidence.
5. **Conflicting evidence stays visible.** Newer and authoritative evidence ranks
   higher, but unresolved material conflict produces no durable proposal.
6. **Every proposed item names its evidence.** The model must return exact row
   IDs from the supplied pack. Unknown, inaccessible, or empty selections fail
   the extraction, which retries.
7. **Packs are bounded.** A proposal pack holds at most 24 protected
   conversation-core events, 8 supporting events, 4 supporting events per
   surface, 500 scanned candidates, and 6,000 estimated pack tokens. Core
   evidence is reserved before supporting evidence; every omitted or truncated
   candidate has a recorded reason. Ranking makes no additional embedding or
   generative-model request.
8. **Provider events remain first-class evidence.** They can support a proposal
   even when their own state update bypasses the suggestion model.

## What good looks like

Slack records a commitment to send the Acme deck on Friday. A meeting confirms
Friday end of day. Monday shows the provider-owned work-item status. An email
contains the draft.

Timeline should:

- preserve each capture as independently cited evidence;
- relate only the events with a direct Acme deck relationship;
- let each proposed task, date, or note cite the exact events that support it;
- preserve Monday's authority over its own status field;
- show unresolved conflicts instead of manufacturing confidence; and
- group approvals according to existing target and authority rules, not because
  the events happened to share one pack.

One pack may support several proposal items or reconciliation outputs. A pack
does not imply one atomic update or one approval action.

## Website and landing messaging

Product copy describes the release customers use; source code alone does not
establish what is deployed. Within that release, copy may say:

- Timeline captures evidence from chat, meetings, email, documents, and work
  systems in one searchable workspace.
- Ask can retrieve cited context across connected sources.
- Durable inferred memory remains reviewable, and provider-owned state keeps its
  source authority.
- Capture work as it happens. Timeline turns directly related evidence from
  connected tools into cited updates for review.
- When work is discussed in chat, confirmed in a meeting, tracked in a work
  system, and clarified by email, Timeline can connect the evidence and cite it
  under each proposed update.

Do not imply that every integration or historical event already participates.

### Claims to avoid

- Fully automatic customer relationship management or project updates without
  authority checks or approvals
- Every suggestion synthesizes every connected source
- Semantic similarity alone proves that two events describe the same work
- One evidence pack always becomes one approval
- Timeline replaces every tracker or system of record

## Non-goals

- Semantic-only or transitive proposal joins
- Private or specific-user background proposal packs
- A durable `evidence_packs` database aggregate
- A new model call solely to assemble or rank a pack
- Continuous pack watchers or workspace-wide reranking on approval views
- Replacing typed Agent Ask retrieval with raw-event packs
- Per-provider prompt implementations instead of one shared builder

## Related decisions

- [ADR 0004: Conversation reviews drive conversational proposals](./adr/0004-conversation-reviews-drive-conversational-proposals.md)
- [ADR 0005: Workspace reconciliation is artifact-centered and approval-backed](./adr/0005-workspace-reconciliation-is-artifact-centered-and-approval-backed.md)
- [ADR 0009: Generic ingest webhooks are evidence-only capture sources](./adr/0009-ingest-webhooks-are-evidence-only.md)
- [ADR 0010: Artifact provenance is tiered and evidence-backed](./adr/0010-artifact-provenance-is-tiered-and-evidence-backed.md)
- [ADR 0014: Cross-source evidence packs use policy-bound related evidence](./adr/0014-cross-source-evidence-packs-use-policy-bound-related-evidence.md)
