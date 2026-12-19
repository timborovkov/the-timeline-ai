# ADR 0017 — Team-agent delegation is scoped and proposal-only

## Status

Accepted; amended 2026-08-26 for member-authorized OAuth and scope-upgrade discovery.

The third-party tool execution portions of this historical decision have been superseded by the [current integration contract](../integration-surfaces.md). Historical evidence retains the visibility recorded at capture.

## Context

Timeline exposes retrieval through static team bearer keys and member-authorized
OAuth, and runs the agent for verified web, Telegram, and Slack members.
External agents also need a way to ask Timeline to reason over the captured
workspace record without granting the delegated agent a human identity or
direct mutation authority.

Bound Telegram groups and Slack channels have the same identity problem. An
unlinked sender may be trusted to invoke the team bot because the shared
conversation is explicitly bound to a Timeline team, but that sender is not a
verified member and must not inherit a binding owner's private data.

The former MCP client captured tool results as immutable raw events. Team-shared
server results could be team-visible, while personal results were private to
their owner. The capture identity included server scope and owner to prevent a
team-visible result from overwriting an earlier private capture.

## Decision

Timeline has three explicit agent tool modes:

- `full` for verified members;
- `proposal_only` for trusted synthetic team actors; and
- `read_only` for team actors that must not create proposals.

`proposal_only` can read team-visible workspace state and create new
task, object-memory, object-change, calendar-create, and
calendar-update/cancellation proposals. Those proposals
are forced to team visibility and record the invocation surface, synthetic
actor kind, and outbound MCP key when present. The mode excludes proposal
revision, personal pins, approval-required `execute_*` tools, and every
canonical mutation. A proposal never implies acceptance; a verified teammate
must review it.

Outbound MCP read principals can list `timeline.ask` so clients can
discover its `read agent:ask` security metadata, and `timeline.remember` so
clients can discover `read capture`. Call-time enforcement remains
independent: a current-protocol token missing the required scope receives HTTP
`403` with an `insufficient_scope` `WWW-Authenticate` challenge, while supported
2025 clients receive equivalent in-band compatibility metadata. A read-only
static key receives a stable forbidden result for `timeline.ask` and
`insufficient_scope` for `timeline.remember`. A static key needs explicit
admin-enabled `agent:ask`; an OAuth grant needs approval from a current owner or
admin, and role demotion invalidates that scope. Authorized agent calls are
stateless and return a bounded cited answer, parsed artifact references,
proposal IDs, and a truncation flag. They execute as the zero-UUID team actor,
which cannot match private authors or specific-user visibility lists. OAuth
retrieval tools outside that delegated call execute as the consenting member and
retain the member's normal visibility boundary.

Unlinked senders in bound Telegram groups and Slack channels use the same
`proposal_only` identity. Linked members retain `full` behavior. Unlinked
direct messages remain rejected.

Timeline’s MCP endpoint checks the delegation depth supplied by the caller.
It accepts the initial call and one level of delegation. Deeper calls return
`delegation_limit`. Request cancellation propagates to the agent, each turn
has a 180-second deadline, and a per-credential limit allows 10 agent calls
per minute.

## Consequences

External agents can delegate workspace reasoning and proposal drafting to
Timeline without persistent MCP conversations or direct proposal-specific MCP
tools. The caller owns conversation context and includes it in later questions.

Administrators and consenting owners can enable agent calls that consume the
workspace’s model budget.

The synthetic identity is deliberately less capable than a verified member.
Future surfaces should reuse this mode instead of inventing provider-specific
prompts, visibility shortcuts, or mutation allowlists.
