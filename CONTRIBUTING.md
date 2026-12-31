# Contributing

Thank you for taking the time to improve The Timeline.

## Important repository status

The source is available under the [Elastic License 2.0](LICENSE), except where
otherwise noted. See that license for permission to use, copy, modify, distribute
and self-host the software and the applicable limitations. Third-party components
retain their own licenses.

General contribution terms are not yet published. The software license does not
establish the terms under which Timeline accepts contributions.

Before substantial work or any pull request:

1. Open a non-sensitive
   [feature or improvement proposal](https://github.com/timborovkov/the-timeline-ai/issues/new?template=contribution_proposal.yml)
   describing the problem and proposed outcome.
2. Wait for a maintainer to confirm the scope and that a contribution can be
   accepted under agreed terms.
3. Keep the implementation within that agreed scope.

If the proposal cannot be discussed publicly, email
[contact@thetimeline.cc](mailto:contact@thetimeline.cc) instead.

## Reporting bugs safely

Use the structured
[bug report form](https://github.com/timborovkov/the-timeline-ai/issues/new?template=bug_report.yml)
for reproducible, non-sensitive defects. Use only your own or synthetic data.
Remove customer content, personal data, credentials, tokens, invite links,
signed URLs, private URLs, and identifiers.

Maintainers set the priority when they triage an issue. `priority: critical` is an
outage, data loss or a security or privacy breach; `high` has significant user
impact or a hard deadline; `medium` is normal planning; `low` is minor. An issue
without a priority label has not been triaged.

Report vulnerabilities privately under [SECURITY.md](./SECURITY.md). Do not open
a public issue or pull request containing an unpatched vulnerability or working
exploit.

## Development expectations

- Use the Bun version in `.bun-version` (currently canary, required for `bun lint`) for installation, scripts, and tests.
- Read [AGENTS.md](./AGENTS.md) and the documentation relevant to the changed
  subsystem.
- Preserve team isolation, item visibility, secret handling, and the privacy
  and trust operating standard.
- Add focused tests for behavior changes and negative tests for permission or
  privacy boundaries. Follow [what a test must prove](docs/testing/README.md#what-a-test-must-prove):
  tests that pin source text, styling, copy, constants or mocks are rejected
  unless they fall under one of its stated exceptions.
- Update affected documentation and public claims in the same change.

## Branches

Use `<owner>/<type>/<description>`, with a short kebab-case description.
The owner is the responsible contributor's handle, regardless of which tool
writes the code. Examples: `<owner>/feat/calendar-sync` or
`<owner>/fix/invite-expiry`. Types: `feat`, `fix`, `docs`,
`refactor`, `test`, `chore`. Do not use `codex/`, `claude/`, or `cursor/`.
Automated dependency-update branches are exempt.

## Validation

Follow the [testing policy](docs/testing/README.md#validation-policy).
Run focused local tests for changed behavior; GitHub runs repo-wide checks.
Required checks gate merging, not committing, pushing, or opening a PR.

## Pull requests

Titles must use `<type>: <clear outcome>`, using the same types as branches.
Keep them short and specific, for example `docs: simplify contributor guidance`
or `fix: prevent duplicate invitations`. Do not include agent names or work diaries.

Keep each PR focused. Default to a short problem/change summary and the checks
run with their results. Add rollout, migration, security, or compatibility details
only when relevant. Link the agreed issue for external contributions.
Do not repeat the diff, narrate the agent's work, or paste logs and standing policy.
Use the [PR template](.github/pull_request_template.md).

Never include production data, customer content, credentials, tokens, private
logs, or screenshots containing sensitive information.

### Stacked pull requests

Maintainers split larger work into a stack with the official
[`gh stack`](https://github.com/github/gh-stack) extension. The bottom PR targets
`main` and each PR above targets the branch below it. Every PR must make sense
and pass checks on its own.

Use the extension rather than setting base branches by hand. PRs in a GitHub stack
follow the rules of `main`; a hand-made PR into a feature branch has no protection.
Merge from the bottom up. Stacks do not work across forks, so contributions from a
fork stay as single PRs.

## Review

CodeRabbit does not review this repository automatically, because it limits
automatic reviews to public repositories with at least 10 stars. A maintainer
starts each review with the "Trigger review" checkbox in CodeRabbit's PR comment.
Do not tag `@coderabbitai` or `@codex` to request one.

Before marking a PR ready:

1. Ask a maintainer to start CodeRabbit's review, and wait for it to cover the
   current head.
2. Address actionable findings yourself. Verify each one first, and reply with
   evidence when you disagree.
3. Rerun checks affected by the fixes, and ask for another review of new commits.
4. Repeat until no actionable findings remain.

The PR's author or agent makes the fixes: do not use CodeRabbit's fix commands or
Finishing Touches. Unavailable or incomplete review is a blocker, not a pass.
CodeRabbit review does not replace the maintainer's merge decision.

This is currently a contributor requirement, not an automated merge gate. GitHub
needs a required check that verifies review completion for the current PR head;
a checklist tick or review of an older commit is insufficient.
