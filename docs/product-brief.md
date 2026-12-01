# Product brief

Timeline turns selected work evidence into cited answers and approval-backed records. Teams capture conversations, notes, meetings, files and provider activity without maintaining another status-reporting system.

## Who it serves

Teams of people and AI agents whose work spans conversations and tools. A project, customer, task or decision gives people a useful place to inspect the history.

For example, a team member preparing for a customer call can see what changed in delivery and which items still need follow-up.

## Product contract

- Capture should be low-friction and intentional; connecting a provider does not authorize indiscriminate collection.
- Source attribution, time and visibility survive ingestion and retrieval.
- Answers explain what the evidence supports and cite it. Missing visible evidence is not proof that something never happened.
- A concrete problem reported in the team’s work can produce a task proposal before anyone commits to fixing it. Eligible routine changes can apply automatically through workspace policy. Other changes wait for authorized review. Human-owned fields and private information keep their boundaries.
- Documents provide reference knowledge; captured events provide work history. Neither should be copied into competing sources of truth.
- Generated updates should reduce repeated reporting, not create another feed requiring attention.

## Scope and non-goals

Current feature behavior belongs in the [domain contracts](README.md); open outcomes belong in [the roadmap](../todo.md). Timeline does not promise universal integration coverage, arbitrary historical imports, collaborative document editing, or end-to-end encryption incompatible with server-side inference. External-account and rollout gates remain explicit.

## Success criteria

A team can answer a question about ongoing work, inspect the cited sources, and identify which parts still need follow-up.

## Constraints

Capture volume, model cost, provider latency and visibility-safe retrieval constrain the experience. Claims must remain bounded by [security evidence](security-gaps.md). [The memory engine](relational-memory.md) explains processing; [design](../design.md) owns interaction rules; [setup](setup/local.md) owns developer onboarding.
