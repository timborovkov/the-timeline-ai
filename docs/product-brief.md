# Product brief

This is the canonical owner of Timeline's audience, positioning, working public
copy and product success criteria. Feature behavior belongs in the linked domain
contracts; this brief does not establish deployment or measured customer results.

Timeline is shared work memory for context-heavy small remote teams using AI
agents. It extracts decisions, progress and next steps from selected internal
conversations, documents and tool activity, keeping the sources and later changes
connected for people and agents.

## Who it serves

Small remote teams whose work spans internal discussions, documents, tickets,
code and AI agents. A teammate or agent picking up a task needs the decision
behind it, what changed and what remains open.

The primary pain is repeatedly losing or reconstructing that context across
tools, teammates and agent sessions. Status chasing, catch-up meetings and missed
commitments are consequences that can demonstrate its cost. Client delivery and
customer conversations remain supported use cases; internal work leads the story.

A founder or team lead responsible for repeated briefing is a possible first
buyer. The specific buyer and an observed internal-work incident still need
validation.

## Why set it up instead of connecting an agent directly to tools?

Source access can be inexpensive while investigating those sources still takes
time, tool calls and model context. A connected agent may need to find the relevant
places, read discussions, establish which decision holds and reconcile later
progress before starting the task.

Timeline's proposed value is maintaining reusable work memory as selected
activity arrives. The next teammate or connected agent can retrieve that memory
and inspect the sources where necessary. Short supporting copy to refine:

> Connectors give your agent sources to investigate. Timeline maintains the
> decisions, progress and history it can reuse.

The comparison is direct source access versus maintained shared memory. Timeline
itself can be accessed over MCP. Do not frame MCP as a competing product, assume
other assistants are stateless, or claim they inevitably return irrelevant noise.
The advantage needs demonstration on the same work and questions.

## What is prepared before a question?

The [memory engine](relational-memory.md) and [workspace objects](objects.md) own
the mechanism and its source-specific boundaries:

| Prepared as captured work is processed | Selected when someone asks |
| --- | --- |
| Project, task and decision records with structured fields and relationships | Which records are relevant to this task |
| Change history, attribution and supporting source references | Which parts of the history to expand |
| Background object summaries describing state, open questions and conflicts | Relevant timeline events and document passages |
| Indexed and associated source evidence | Context admitted under visibility, relevance, time and size limits |

Summaries are derived caches and can be pending, stale or unavailable. Accepted
state, pending changes and claims in source material remain distinguishable.
Relevance or recency alone does not establish that a decision was accepted or
superseded. The exact answer to an arbitrary future question is still assembled
at read time.

Most initial value should come from extracting context from work already
happening. Manual notes and authorized agent handoffs add to that memory; they
should not sound like a new reporting ritual required to create its value.

## Working public copy

Keep this provisional opening while developing the supporting explanation:

> **Context shouldn’t be a research project.**
>
> The decision is in Slack. The implementation is on GitHub. What changed is
> buried in another thread.
>
> Timeline turns your team’s internal work into shared memory—keeping decisions,
> progress and their sources connected for people and AI agents.

Public copy should make the direct-connector distinction clear near the opening,
before protocol details or an inventory of features. Explain the effort of
reconstructing work and the memory Timeline maintains. Generic readiness claims
do not express that reason to adopt.

### Narrative and first demonstration

1. Establish the internal-work problem and the shared-memory category.
2. Show context extracted from sources the team already uses.
3. Open a structured record, its history and supporting evidence before the
   agent asks. Then show how a person or agent uses that context for the next task.
4. Show a later change and what remains open. An authorized agent progress note
   can add continuity across sessions.
5. Explain the supported starting source and a question the team can verify.

An illustrative internal example: the team agrees to keep an old importer until
backfill validation passes. A pull request for the new importer merges, while
the linked validation task remains open. The demonstration should connect the
decision, implementation progress and outstanding check through their sources.
Treat it as an example to verify, not a customer result or proof of universal
cross-source resolution.

Projects, tasks, decisions, boards, updates and handoffs are ways to organize or
use shared memory. Present their practical outcomes after the product is clear.

## Product contract

- Capture should be low-friction and intentional; connecting a provider does not authorize indiscriminate collection.
- Source attribution, time and visibility survive ingestion and retrieval.
- Answers explain what the evidence supports and cite it. Missing visible evidence is not proof that something never happened.
- A concrete problem reported in the team’s work can produce a task proposal before anyone commits to fixing it. Eligible routine changes can apply automatically through workspace policy. Other changes wait for authorized review. Human-owned fields and private information keep their boundaries.
- Documents provide reference knowledge; captured events provide work history. Neither should be copied into competing sources of truth.
- Generated updates should reduce repeated reporting, not create another feed requiring attention.

## Scope and non-goals

Current feature behavior belongs in the [domain contracts](README.md); open
implementation outcomes belong in [the roadmap](../todo.md). Timeline does not
promise universal integration coverage, arbitrary historical imports,
collaborative document editing, or end-to-end encryption incompatible with
server-side inference. External-account and rollout gates remain explicit.

MCP availability does not establish automatic context injection into every
Claude Code, Codex or other agent session. Promise automatic delivery only for a
demonstrated client integration. Do not claim complete contradiction resolution,
that every source contributes to every update, or that selected captures contain
the whole team's history. Keep source coverage, pending changes and missing
evidence visible where they affect the task.

## Success criteria

Pilot evidence should establish fast text/voice capture, relevant cited answers,
useful current object state, correct-version document retrieval, and first-day
usefulness for a new member. Targets are experiments, not achieved performance
claims. The roadmap owns the pilot measurement work.

Validate the shared-memory promise with an internal decision, subsequent activity
and a real task. Compare time to useful context, tool calls, model usage and
correctness with the team's existing source-connected agent workflow. Check later
changes as well as the first lookup, and record how much human correction the
memory needs. Setup time, the strongest buyer and a real incident demonstrating
the cost remain open questions. Do not publish quantified savings before this
evidence exists.

## Constraints and document ownership

Capture volume, model cost, provider latency and visibility-safe retrieval
constrain the experience. Claims must remain bounded by
[security evidence](security-gaps.md) and verified source-path rollout.

Keep positioning and working copy here. [Public-site patterns](design/public.md)
own presentation; the [public document registry](public-site-registry.md) owns how
implemented public copy reaches metadata, sitemap and LLM discovery. Updating
this brief is not evidence that those runtime surfaces have changed.

[The memory engine](relational-memory.md) explains processing;
[design](../design.md) owns interaction rules; [setup](setup/local.md) owns
developer onboarding. Link to these owners rather than rewriting their contracts
as marketing copy.
