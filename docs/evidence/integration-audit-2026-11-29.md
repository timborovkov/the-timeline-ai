# Integration audit — 2026-11-29–30

Owner-requested work record. Official-documentation and source review, finding
repairs, focused synthetic checks and independent second reviews cover the
implemented integrations below. The webhook-first follow-up additionally covers
Calendar, Firecrawl, Granola recovery and readability of the accumulated changes.
Focused local validation and independent second review of that follow-up are complete.

Branch: `timborovkov/fix/integration-audit-refresh`. At the owner's requests, updated
from main, including native HubSpot, Notion and Granola, and then fast-forwarded to
`165b396d` on November 30. All audit work was preserved. The last upstream change
removed raw evidence artifacts and standardized unrelated Tailwind classes; it did
not conflict with this work. The owner authorized PR publication and CI on November
30; the changes are published in [PR #649](https://github.com/timborovkov/the-timeline-ai/pull/649).
No deployment, provider-setting change or live customer mutation was performed.

This is dated evidence, not a replacement for the [integration contract](../setup/integrations.md),
[delivery architecture](../relational-memory.md#integration-delivery), or
[provider register](../providers.md). Source and synthetic checks do not certify
production delivery, credentials, app approval or provider-console configuration.

## Coverage and outcome

Reviewed auth and permissions, credential persistence, selected-resource bounds,
pagination, timeouts, throttling, webhook authentication/replay, tenant/visibility
boundaries, disconnect and setup/recovery clarity. All reproduced findings were
patched and reviewed again. Nine native integrations and six additional connection
surfaces are implemented; separate Google/GitHub sign-in was included.

| Integration | Checked and repaired | Second review |
| --- | --- | --- |
| GitHub | Supported REST pin; OAuth failures and refresh validation; bounded resource/org discovery; sanitized errors; installation cache preserves rotated credentials; sign-in validates stable identity before email lookup. | Complete |
| Google Drive | Required read/offline consent; refreshed source browsing; bounded shared-drive/folder/comments/permissions reads; no partial snapshots; disconnect preserves grants used by sign-in, another Drive connection or the owner's Calendar imports across workspaces. | Complete |
| Linear | Refresh expiry/skew and rotated-grant persistence; complete discovery; sanitized errors; malformed signatures and stale signed webhook timestamps rejected. | Complete |
| Monday.com | Current 2026-10 version pin in adapter/canary/setup; stable account identity required; board/document pagination bounds; errors retain fixed recovery classifications; optional workspace-label scope failures retain their fallback. | Complete |
| Slack | Complete channel discovery; bearer downloads restricted to Slack's file host; unsupported rotating grants rejected before storage; durable encrypted event/command/button admission; source-deletion replay protection; ambiguous outbound sends do not trigger duplicate fallback sends. | Complete |
| Sentry | Least-privilege read scopes for new grants; supported organization-issues endpoint with selected-project filter; legacy cursor recovery; bounded pagination and sanitized authorization errors. | Complete |
| HubSpot | Date-versioned OAuth and signed notifications checked; revoked CRM access classification and refresh persistence repaired; selected pipeline and webhook lifecycle checked. | Complete |
| Notion | Current API version, OAuth refresh, signed notifications and scope checked; request/page bounds prevent committing incomplete nested-page snapshots. | Complete |
| Granola | Key/space/folder consent, cutoff, field allowlist, transcript restrictions, signed endpoint partitions and cleanup checked; bounded folder/transcript pages and cross-job cursor cycles; daily incremental recovery plus weekly full inventory. Rollout remains gated. | Complete |
| Telegram | Sanitized token-bearing transport/provider errors; redirects blocked; encoded download paths; capped inbound body; infrastructure failures remain retryable, ambiguous ordinary-command outcomes do not request automatic replay. | Complete |
| Google Calendar | Private ownership/mirror lifecycle, quota recovery and expired-cursor rebuild checked; authenticated push channels now trigger durable sync; automatic renewal, disconnect invalidation and daily recovery replace routine 15-minute polling. | Complete |
| Timeline MCP / ingest | Issuer/resource binding, PKCE, rotation/replay, capability scopes, host/origin checks and ingest credentials checked; no new finding. | Complete |
| Email / Resend | Streamed webhook body bound before verification; signatures, identity, attachment SSRF/size constraints, sender policy and durable idempotent delivery checked. | Complete |
| Meeting bots / Recall | Request deadlines, canonical endpoints, latest status and missing-bot behavior repaired; removed unsupported duplicate realtime subscription; signed status/transcript routing checked. | Complete |
| Website sources / Firecrawl | Bounded result pagination, deadlines and continuation URL checks; completion webhook resumes a saved crawl; actor, cancellation, quota and billing checks remain in the existing runtime; slower recovery handles missing notifications. | Complete |

Jira, Confluence, Figma, Stripe, Salesforce, Attio, Asana, Trello, Basecamp, GitLab,
Bitbucket, Datadog, Discord, Pipedrive, Close, Zendesk and Intercom remain planned.
Their availability claims and catalog surfaces were checked; there is no adapter
to certify. Third-party custom MCP lookup is retired and was not revived. Hosting,
inference and telemetry processors remain a separate provider-register concern.

## Cross-cutting repairs and review corrections

Credential refresh locks the stored credential row, rereads the current grant and
commits its replacement before releasing the lock. Source browsing, selections,
worker sync and webhook setup use that path. Small credential-context factories
keep persistence and refresh bound to the same owner. Provider-specific policies
remain separate. Linear's refresh helper no longer recurses through a dummy
persistence callback. PGlite refresh/rollback and shared-grant regressions pass;
real multi-session PostgreSQL behavior has not been independently exercised.

Slack ingress stores encrypted content separately from opaque BullMQ receipts,
with an independent expiry. Commands/buttons have shorter retention and a single
processing attempt. Admission is bounded; uncertain slash-command receipt returns
Slack's displayable ephemeral warning. Meeting confirmation keeps its atomic
claim. Content-free deletion receipts serialize source deletion against capture
so a failed create retried after deletion cannot restore the message. Independent
review caught lazy queue cleanup, deletion ordering and missing worker agent-error
reporting; all were repaired. One expiry helper now owns both storage and execution
age policy. Redis retention and migration requirements are documented in their
owning setup/security references.

The shared native webhook worker now resumes `processing` targets after a stalled
job retry under its stable queue identity. Previously a process crash after claim
could leave that target permanently skipped. The persistence regression verifies
that interrupted targets remain eligible; terminal targets remain excluded.

Calendar notifications bind the random channel, hashed secret, provider resource,
expiry and increasing message number to the current owner. A durable version/due
marker survives queue failure. Mirror/cursor commits lock the import row so a
notification during persistence cannot be overwritten by tomorrow's recovery time.
Selection changes and disconnect invalidate local routing before best-effort remote
cleanup. Notification payloads do not contain imported event details.

Firecrawl registers only `completed`: the provider sends that terminal notification
for successful, failed and cancelled crawls. Timeline verifies the exact-body HMAC,
resolves the stored crawl ID rather than caller metadata, and fetches authoritative
results under the original principal. It does not ingest callback page content.
The run's due marker recovers failed enqueue or callbacks arriving while the job is
active. Terminal queue receipts are replaced for unfinished runs; a plain BullMQ
retry would retain the exhausted stalled-job failure marker. The worker rechecks
terminal run state before doing work. Supported loopback development and existing
pre-rollout crawl checkpoints retain bounded polling exceptions.

Review also reproduced and corrected a Monday optional-scope classification
regression, and a Telegram `/new` failure that could request redelivery after
resetting history and subsequently reset a newer conversation. Telegram `/ask`
and `/note` retain their existing durable recovery. No universal exactly-once claim
is made for ordinary commands or external writes.

## Official references consulted

- Google: [OAuth and project-wide revocation](https://developers.google.com/identity/protocols/oauth2/web-server),
  [Drive pagination](https://developers.google.com/workspace/drive/api/reference/rest/v3/drives/list),
  [Calendar incremental sync](https://developers.google.com/workspace/calendar/api/guides/sync),
  [Calendar errors](https://developers.google.com/workspace/calendar/api/guides/errors),
  [Calendar push channels](https://developers.google.com/workspace/calendar/api/guides/push).
- GitHub: [REST versions](https://docs.github.com/en/rest/about-the-rest-api/api-versions),
  [webhook verification](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries).
- Linear: [OAuth](https://linear.app/developers/oauth-2-0-authentication),
  [webhooks](https://linear.app/developers/webhooks).
- Monday: [versioning](https://developer.monday.com/api-reference/docs/api-versioning),
  [account identity](https://developer.monday.com/api-reference/reference/account),
  [error handling](https://developer.monday.com/api-reference/docs/error-handling).
- Slack: [Events API](https://docs.slack.dev/apis/events-api/),
  [conversation pagination](https://docs.slack.dev/reference/methods/conversations.list/),
  [files](https://docs.slack.dev/reference/objects/file-object/),
  [rate limits](https://docs.slack.dev/apis/web-api/rate-limits/),
  [token rotation](https://docs.slack.dev/authentication/using-token-rotation/),
  [message delivery](https://docs.slack.dev/reference/methods/chat.postMessage/).
- Sentry: [authentication](https://docs.sentry.io/api/auth/),
  [permissions](https://docs.sentry.io/api/permissions/),
  [organization issues](https://docs.sentry.io/api/events/list-an-organizations-issues/).
- HubSpot: [OAuth migration](https://developers.hubspot.com/changelog/v1-oauth-api-deprecation),
  [signature validation](https://developers.hubspot.com/docs/apps/legacy-apps/authentication/validating-requests).
- Notion: [versioning](https://developers.notion.com/reference/versioning),
  [refresh](https://developers.notion.com/reference/refresh-a-token),
  [webhooks](https://developers.notion.com/reference/webhooks).
- Granola: [OpenAPI](https://docs.granola.ai/api-reference/openapi.json),
  [overview](https://docs.granola.ai/introduction),
  [key/space setup](https://docs.granola.ai/help-center/sharing/integrations/granola-api),
  [webhooks](https://docs.granola.ai/webhooks).
- [Telegram Bot API](https://core.telegram.org/bots/api).
- Recall: [create](https://docs.recall.ai/reference/bot_create),
  [retrieve](https://docs.recall.ai/reference/bot_retrieve),
  [leave](https://docs.recall.ai/reference/bot_leave_call_create),
  [signed requests](https://docs.recall.ai/docs/authenticating-requests-from-recallai).
- Resend: [webhook verification](https://resend.com/docs/webhooks/verify-webhooks-requests),
  [idempotency](https://resend.com/docs/dashboard/emails/idempotency-keys).
- Firecrawl: [crawl creation](https://docs.firecrawl.dev/api-reference/endpoint/crawl-post),
  [result pagination](https://docs.firecrawl.dev/api-reference/endpoint/crawl-get),
  [webhook authentication](https://docs.firecrawl.dev/webhooks/security),
  [terminal-event semantics](https://docs.firecrawl.dev/webhooks/events).
- [MCP authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization).
  [Figma remote MCP](https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/)
  was consulted for availability claims only; it does not establish Timeline support.

## Validation and limits

The initial audit passed focused provider/client/webhook, native scope/health,
worker lifecycle, Google disconnect, Calendar ownership, Firecrawl runtime,
Timeline MCP/ingest, messaging, and catalog/connection/public-availability checks.
The webhook follow-up adds tests for authenticated callbacks, body bounds,
duplicate/out-of-order notifications, renewal, notification-during-sync, pending
crawl continuation, missed-callback recovery, interrupted native webhook targets
and retained queue receipts. Independent reviews cover the working tree against
`165b396d`, including untracked source, tests and migrations; all verified findings
were resolved.

Follow-up results: the five callback/Calendar/Firecrawl test files passed; the
scheduler and runtime suites were rerun with the required Cloud configuration and
passed all 27 tests, including loopback and pre-rollout continuation. Queue/native
webhook/integration worker checks passed across three files. Credential/scope,
Linear and Slack admission checks passed; all four Granola files and six shared
webhook-persistence tests passed in the independent review. The platform authority
suite passed all 25 tests. Changed TypeScript lint, formatting and diff checks pass;
all 17 changed Markdown files have valid relative paths and anchors. Compose YAML
and callback environment forwarding were checked. No deployed configuration was
changed. Web route types regenerate successfully.

Earlier local typecheck failures used stale package-level dependency links from a
previous installation, including PostgreSQL and LangSmith. Removing the generated
links and reinstalling with the frozen Bun lockfile resolved those errors. Two new
Firecrawl test mocks also needed to accept the scan function's optional dependency
argument. Full local typechecking, built-package import checks and formatting now
pass; GitHub CI is in progress. Runtime tests use Bun; native Bun lint is the
supported analyzer.

No live OAuth rotation, provider-console registration, paid crawl, meeting bot,
SMTP delivery or production webhook was exercised. Synthetic tests and PGlite do
not establish deployed configuration, real multi-process PostgreSQL locking or
actual process-crash recovery. Granola stays disabled pending its live canary.
Slack optional token rotation is explicitly unsupported. Existing broader Sentry
grants are not claimed revoked. Drive's Calendar guard uses owner identity because
Calendar stores no Google subject; it is conservative, not proof that every
connection belongs to a distinct Google account.

Deployment requires migrations, Redis/workers, reachable HTTPS callbacks and the
Firecrawl account signing secret. [Who registers webhooks](../setup/integrations.md#who-registers-webhooks)
links the provider-specific operator actions. No external setup is inferred from
source code or marked complete by this audit.
