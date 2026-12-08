<p align="center">
  <img src="./docs/timeline-logo.svg" alt="The Timeline logo" width="112" height="112" />
</p>

<h1 align="center">The Timeline</h1>

<p align="center">
  Shared work memory for small remote teams and their AI agents.
</p>

<p align="center">
  <a href="https://thetimeline.cc">Website</a> ·
  <a href="https://thetimeline.cc/help">Help</a> ·
  <a href="./SUPPORT.md">Support</a> ·
  <a href="./CONTRIBUTING.md">Contributing</a> ·
  <a href="./plugins/timeline/skills/README.md">Agent plugins</a> ·
  <a href="docs/setup/local.md">Local setup</a> ·
  <a href="docs/README.md">Developer docs</a>
</p>

The Timeline organizes selected internal conversations, documents and tool
activity into source-linked projects, tasks and decisions with change history.
Teammates and connected agents can recover the reasoning behind the work, see
what changed and pick up the next task with that context.

The [product brief](docs/product-brief.md) owns the audience, positioning, working
public copy and the distinction from connecting an agent directly to source tools.

## Features

- Capture notes, messages, voice memos, files and meetings.
- Connect Slack, GitHub, Linear, Google Drive, Monday.com, Sentry and custom MCP servers.
- Search across projects, people, tasks, documents and calendars.
- Generate cited answers, project updates, daily digests and handoff briefs.
- Keep access scoped to each team and its source visibility settings.
- Connect external agents through the [Timeline plugins and MCP interface](plugins/timeline/skills/README.md). Agents read cited context over MCP and write notes through remember, ingest email, or an authenticated webhook. They can fetch [setup.md](https://thetimeline.cc/agents/setup.md) and the [published skill](https://thetimeline.cc/agents/SKILL.md).

The project is under active development; APIs and migrations may change.

## Getting started

Use the hosted app at [thetimeline.cc](https://thetimeline.cc), or follow the
[local development guide](docs/setup/local.md) to work on the code.
Coding-agent workflows are bundled in [`.agents/skills`](.agents/skills/README.md),
including cloud setup requirements and the repository-specific React Doctor gate.

Local development requires **Bun canary** (pinned in `.bun-version` for `bun lint` / `bun fmt` / `bun check`) and **Docker**.
The setup guide covers dependencies, environment variables, infrastructure,
database migrations and starting the app at `http://localhost:3000`.

For a populated workspace, see the [demo guide](docs/demo-corpus.md), including
seed/reset commands and test logins. The verified demo requires a development
OpenRouter API key for indexing. Existing PostgreSQL 16 installations must follow
the [PostgreSQL 18 upgrade guide](docs/setup/postgres18.md) before updating.

## Repository layout

| Path | Purpose |
| --- | --- |
| `apps/web` | Next.js app, public website and API routes |
| `apps/worker` | Background jobs for capture, extraction and sync |
| `packages/db` | Database schema and migrations |
| `packages/shared` | Data access, AI, integrations and domain logic |
| `packages/test-support` | Shared test utilities |
| `plugins/timeline` | Agent plugins and skills |
| `docs` | Architecture, setup and operations guides |

The stack uses PostgreSQL, Redis, Qdrant and S3-compatible storage, with model
calls routed through a shared OpenRouter inference layer.

## Development

Follow [local setup](docs/setup/local.md) and [testing policy](docs/testing/README.md). Commands and dependency versions are owned by `package.json` and `.bun-version`; [AGENTS.md](AGENTS.md) defines the repository operating contract.


## Documentation

- [Developer documentation](docs/README.md)
- [Architecture and memory model](docs/relational-memory.md)
- [Integrations and MCP](docs/setup/integrations.md)
- [Deployment](docs/railway.md) and [operations](docs/operations.md)
- [Design system](design.md)
- [Security and privacy](https://thetimeline.cc/trust)

## Contributing and support

Read [CONTRIBUTING.md](CONTRIBUTING.md) and agree the scope with a maintainer before
starting substantial work. For help or bug reports, see [SUPPORT.md](SUPPORT.md).
Report security vulnerabilities privately through [SECURITY.md](SECURITY.md).

## License

This repository is licensed under the [Elastic License 2.0](LICENSE)
(`Elastic-2.0`), except where otherwise noted. You may use, modify, redistribute
and self-host the software subject to its terms, including restrictions on
providing it as a hosted or managed service, circumventing license-key
functionality, and removing licensing or copyright notices.

Elastic License 2.0 is a source-available license, not an OSI-approved open-source
license. Third-party components retain their own licenses. See
[CONTRIBUTING.md](CONTRIBUTING.md) for contribution guidance.

Agent coworker reporting, owner-delegated provisioning and rollout details: [agent coworkers](docs/agent-coworkers.md).
