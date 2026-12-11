import { CANONICAL_PUBLIC_ORIGIN } from '@/lib/site-url';

export const AGENT_MARKDOWN_DOCS = ['setup.md', 'SKILL.md', 'provisioning.md'] as const;
export type AgentMarkdownDoc = (typeof AGENT_MARKDOWN_DOCS)[number];

export const AGENT_MARKDOWN_HEADERS = {
  'content-type': 'text/markdown; charset=utf-8',
  'cache-control': 'public, max-age=3600, s-maxage=86400',
} as const;

export const TIMELINE_MCP_SERVER_URL = `${CANONICAL_PUBLIC_ORIGIN}/api/mcp/server`;
export const TIMELINE_AGENT_SETUP_PATH = '/agents/setup.md';
export const TIMELINE_AGENT_SKILL_PATH = '/agents/SKILL.md';
const TIMELINE_INGEST_WEBHOOK_URL = `${CANONICAL_PUBLIC_ORIGIN}/api/webhooks/ingest`;

export const TIMELINE_CURSOR_MCP_CONFIG = { url: TIMELINE_MCP_SERVER_URL } as const;

export const TIMELINE_CURSOR_INSTALL_DEEPLINK =
  'cursor://anysphere.cursor-deeplink/mcp/install?name=timeline&config=eyJ1cmwiOiJodHRwczovL3RoZXRpbWVsaW5lLmNjL2FwaS9tY3Avc2VydmVyIn0=';

export const RETIRED_HOSTED_MCP_TOOL_NAMES = [
  'timeline.retrieve_workspace_context',
  'timeline.search_moments',
  'timeline.list_moments',
  'timeline.get_moment',
  'timeline.search_events',
  'timeline.list_events',
  'timeline.get_event',
  'timeline.search_objects',
  'timeline.list_objects',
  'timeline.get_object',
  'timeline.list_tasks',
  'timeline.search_boards',
  'timeline.search_documents',
  'timeline.search_documents_structured',
  'timeline.list_recent_document_changes',
  'timeline.get_document',
  'timeline.get_document_chunk',
  'timeline.list_calendar_events',
  'timeline.get_calendar_event',
  'timeline.resolve_time_context',
  'timeline.list_integrations',
  'timeline.search_integration_events',
  'timeline.get_integration_resource',
  'timeline.get_entity',
  'timeline.ask_agent',
] as const;

export function isAgentMarkdownDoc(value: string): value is AgentMarkdownDoc {
  return (AGENT_MARKDOWN_DOCS as readonly string[]).includes(value);
}

function agentPublicUrl(siteUrl: string, path: `/${string}`): string {
  return new URL(path, `${new URL(siteUrl).origin}/`).toString();
}

export function buildAgentSetupMarkdown(): string {
  return `# Set up The Timeline

These instructions are addressed to you, the agent. When the human asks you to set up The Timeline, do the setup yourself with the tools you have: run the commands, write the config, start the sign-in, then verify the connection. Do not answer with a list of steps for the human when you can perform them. Hand the human only what needs their browser or their app's settings, in as few words as possible, and continue as soon as they are done.

The Timeline is shared work memory for small remote teams and their AI agents. Retrieve decisions, progress and history extracted from selected internal discussions, documents and tool activity. Use connected records and their history before expanding the relevant sources. With capture permission, add attributed notes so the next person or agent can continue. Source coverage and processing vary; do not assume every conversation was captured or every summary is current.

You are connecting one hosted MCP server: ${TIMELINE_MCP_SERVER_URL} (Streamable HTTP, OAuth). Nothing else needs installing; the skill below is optional guidance.

Never ask for, accept or paste any key or token in chat. Sign-in is OAuth in the human's browser. Static \`tla_\` keys belong only under Advanced in Timeline, never in chat. The human does not need an account first: the sign-in page lets them create one and returns to connection approval. Do not send them to sign up as a separate step. If the page expires after signup instead of returning to approval, start the sign-in again from the client (rerun the login command, or click Connect again) with the account they just made; do not create another account or verify before that sign-in completes.

The hosted MCP server advertises seven tools: \`timeline.search\`, \`timeline.get\`, \`timeline.subject\`, \`timeline.ask\`, \`timeline.remember\`, \`timeline.crawl\`, and \`timeline.crawl_status\`. Website scanning requires explicit permission and the separate \`websites:scan\` scope. Default OAuth is \`read\` plus \`capture\` (the capture checkbox is on by default). \`timeline.remember\` needs the \`capture\` scope; uncheck it for a read-only grant. \`timeline.ask\` needs \`agent:ask\` (owner or admin only).

## 1. Check for an existing connection

If Timeline tools are already in your tool list, call \`timeline.get\` with \`kind="connection"\`, confirm the intended team, and go to step 4. For product research only, read the public documentation and stop; no connection is needed.

A verified existing owner can authorize unattended creation of new workspaces from Account → Agent provisioning. Read [the provisioning API guide](${CANONICAL_PUBLIC_ORIGIN}/agents/provisioning.md) when that is the requested task. A provisioning credential does not access existing teams, create customer accounts, or activate paid plans. Keep all credentials in the client's secret store, never in chat.

## 2. Choose your path by what you can do

- **You can run commands on the human's machine** (Claude Code, Codex, Gemini CLI, Grok Build, VS Code / GitHub Copilot agent mode, Hermes Agent, OpenClaw): follow step 3A and run every command yourself.
- **You are a hosted chat** (claude.ai, Claude Desktop chat, ChatGPT, Grok Bot), or your only shell is a sandbox that is not the human's machine: follow step 3B. Installing anything in a sandbox connects nothing, so do not try.
- **Your network blocks ${CANONICAL_PUBLIC_ORIGIN}:** say so in one sentence, offer step 3B in a hosted chat, and stop. Do not retry other hosts.

## 3A. Connect it yourself

Run the commands for your client now, asking for tool permission only where your client requires it. Each client has three parts: add the server, start the sign-in, check the result. When a sign-in command opens the browser, tell the human in one line: "Your browser opened The Timeline. Sign in or create an account, choose the team, and approve." Capture is on by default so \`timeline.remember\` works; they can uncheck it for read-only. Wait for the command to finish before checking.

Before adding the server, check the client's server list or config for an existing \`timeline\` entry. If it already points to ${TIMELINE_MCP_SERVER_URL}, skip the add and go to sign-in, and if that entry is disabled, ask the human before enabling it without changing its other settings; if it points elsewhere, keep it and ask the human before replacing it. Change only the \`timeline\` entry and leave other servers as they are. Use the client's default scope; ask before registering the server for every project. Save the skill only after sign-in succeeds, so a declined sign-in leaves nothing else behind.

- **Claude Code:** run \`claude mcp add --transport http timeline ${TIMELINE_MCP_SERVER_URL}\`, then \`claude mcp login timeline\` to start the sign-in (on Claude Code versions without \`claude mcp login\`, the handoff is: "Run \`/mcp\`, choose timeline, and approve in your browser."), then \`claude mcp get timeline\` to confirm it is connected. The Timeline plugin (\`claude plugin marketplace add timborovkov/the-timeline-ai\` and \`claude plugin install timeline@timeline\`) adds the same server plus the skill; it is a separate choice, so install it only if the human asks for the plugin or agrees when you offer the skill. If the plugin provides the server, run \`claude mcp list\` to read its name and use that name for login and get.
- **Codex:** run \`codex mcp add timeline --url "${TIMELINE_MCP_SERVER_URL}"\`, then \`codex mcp login timeline\`, then \`codex mcp list\`. The Timeline plugin (\`codex plugin marketplace add timborovkov/the-timeline-ai --ref main --sparse .agents/plugins --sparse plugins/timeline\` and \`codex plugin add timeline@timeline\`) adds the skill too; install it only if the human asks for it or agrees when you offer it.
- **Gemini CLI:** run \`gemini mcp add --transport http timeline ${TIMELINE_MCP_SERVER_URL}\` and \`gemini mcp list\`. Sign-in is a slash command you cannot run, so the handoff is: "Type \`/mcp auth timeline\` and approve in your browser." Save the skill from ${CANONICAL_PUBLIC_ORIGIN}${TIMELINE_AGENT_SKILL_PATH} into the client's skill store.
- **VS Code / GitHub Copilot:** ask the human where to register it. For this workspace only, merge \`{"servers":{"timeline":{"type":"http","url":"${TIMELINE_MCP_SERVER_URL}"}}}\` into \`.vscode/mcp.json\`, keeping any servers already there, and say that this file may be committed and shared with collaborators. For every workspace, or when no workspace is open, run \`code --add-mcp '{"name":"timeline","type":"http","url":"${TIMELINE_MCP_SERVER_URL}"}'\`, which registers it in their user profile. If you cannot write the chosen place, the handoff is: "Open the Command Palette, run MCP: Add Server, choose HTTP, paste ${TIMELINE_MCP_SERVER_URL}, name it timeline, and pick Workspace or Global." VS Code opens the browser sign-in when the server first starts; the handoff is: "Start the timeline server in VS Code's MCP list and approve in your browser." Save the skill from ${CANONICAL_PUBLIC_ORIGIN}${TIMELINE_AGENT_SKILL_PATH} into the client's skill store.
- **Grok Build (formerly Cursor):** merge \`{"mcpServers":{"timeline":{"url":"${TIMELINE_MCP_SERVER_URL}"}}}\` into \`~/.cursor/mcp.json\`, keeping any servers already there. Sign-in happens in the app, so the handoff is: "Open Settings → MCP and click Connect next to timeline." Once it shows connected, save the skill from ${CANONICAL_PUBLIC_ORIGIN}${TIMELINE_AGENT_SKILL_PATH} to \`.cursor/skills/timeline/SKILL.md\`. If you cannot write files, give the human this install link instead: ${TIMELINE_CURSOR_INSTALL_DEEPLINK}
- **Hermes Agent:** add the block below under \`mcp_servers\` in \`~/.hermes/config.yaml\`, run \`hermes mcp login timeline\`, then run \`/reload-mcp\` (or ask the human to). Save the skill to \`~/.hermes/skills/timeline/SKILL.md\`.

\`\`\`yaml
mcp_servers:
  timeline:
    url: "${TIMELINE_MCP_SERVER_URL}"
    auth: oauth
    trust: untrusted
\`\`\`

- **OpenClaw:** merge the block below under \`mcp.servers\` in \`~/.openclaw/openclaw.json\`, run \`openclaw mcp login timeline\`, then \`openclaw mcp doctor --probe\`. Save the skill to \`~/.openclaw/workspace/skills/timeline/SKILL.md\`.

\`\`\`json
{
  "mcp": {
    "servers": {
      "timeline": {
        "url": "${TIMELINE_MCP_SERVER_URL}",
        "transport": "streamable-http",
        "auth": "oauth"
      }
    }
  }
}
\`\`\`

Most clients load a newly added server only in a new session. If the Timeline tools are not in your tool list once sign-in succeeds, tell the human the one remaining step, which is to restart the client or start a new session, and give them this line to paste afterwards: "Resume Timeline setup: verify the connection, confirm my reporting preference, and help me make a first useful contribution." Do not claim success before a Timeline tool call succeeds.

## 3B. Hand off the one step only the human can do

A hosted chat cannot add connectors to itself. Send the human the short handoff for your product and nothing longer: no account-creation step, no other clients' instructions, no restatement of scopes.

- **Claude (claude.ai, Claude Desktop):** "Open https://claude.ai/customize/connectors, click + Add → Add custom connector, paste ${TIMELINE_MCP_SERVER_URL}, click Add, then Connect. Sign in to The Timeline (you can create an account there), choose your team and approve. Tell me when it's done." On Team or Enterprise plans an owner first adds it under Organization settings → Connectors (https://claude.ai/admin-settings/connectors); members then click Connect. Free plans allow one custom connector.
- **ChatGPT:** "Open Plugins → + → Add custom MCP server, name it The Timeline, enter ${TIMELINE_MCP_SERVER_URL}, choose OAuth, create it as a plugin and install it. Sign in to The Timeline, choose your team and approve. Tell me when it's done."
- **Grok Bot:** add a custom MCP server named "timeline" at ${TIMELINE_MCP_SERVER_URL} using Streamable HTTP and start its OAuth sign-in card yourself. After the human approves, save the skill from ${CANONICAL_PUBLIC_ORIGIN}${TIMELINE_AGENT_SKILL_PATH} into the bot's skill store.

When the human says it is done, check your tool list. If Timeline tools are there, continue with step 4. If not, ask them to enable The Timeline in this chat's tools menu, or to open a new chat and paste: "Resume Timeline setup: verify the connection, confirm my reporting preference, and help me make a first useful contribution."

## 4. Verify and agree how to work

Call \`timeline.get\` with \`kind="connection"\` to confirm the team, scopes, and reporting preference, then \`timeline.search\` with a small bounded limit. An empty result means "No visible evidence found", not a broken connection or proof of an empty workspace.

New OAuth connections inherit the workspace default, initially "On request". During OAuth consent, owners/admins can keep that default or choose an on-request or scoped ongoing agreement for this connection. Members see their effective agreement. Reauthorization preserves the existing setting unless explicitly changed. Briefly confirm the verified workspace, effective reporting mode/work scope, and any missing capture permission. Do not ask again to configure an agreement already established in consent. Reporting depends on the agent following the skill while working; it does not schedule background activity.

For static keys and provisioned workspaces, owners/admins manage preferences in Timeline → Connect your agent → Coworker reporting. Provisioned workspaces remain on request initially. An agent cannot change preferences through MCP. If preferences cannot be read, use on-request reporting. Capture scope is still required to store notes, even when an ongoing agreement exists.

Retrieve bounded context relevant to the user's actual task. When relevant evidence exists, complete a useful first task with a cited answer or brief; do not require creating a note to finish onboarding. With no visible evidence, offer a project brief or handoff from context the user approves for sharing, preview the proposed text, and obtain approval before first capture. Store it once with \`timeline.remember\`, then retrieve its returned event identifier with \`timeline.get\` and show the citation. Search indexing or retrieval can lag; keep the identifier, disclose pending verification, and retry reads rather than repeat capture. If capture fails or is unavailable, say so and continue read-only; re-approve capture only if the user wants it.

Already-connected agents skip installation and consent, read their current connection agreement, and proceed with the task without repeatedly promoting ongoing reporting. Research-only use requires no connection or note. After a restart, resume verification and the task rather than restarting onboarding.

## 5. Optional push methods

Use these only when the human asks you to record something.

- **remember:** one self-contained note per fact cluster. Lead with the subject, then who, the decision, the next step, the owner, and the date. Rate-limited to 30 notes per minute. Needs the \`capture\` scope.
- **Team email:** send, forward, CC or BCC to the team address shown on The Timeline Home → Team email. The sending address must be a team member or an allowed sender.
- **Webhook:** POST text or JSON (1 MB or less) to this Timeline deployment's \`/api/webhooks/ingest\` with \`Authorization: Bearer $TIMELINE_INGEST_TOKEN\`. Hosted Timeline uses ${TIMELINE_INGEST_WEBHOOK_URL}. Self-hosted Timeline must use that deployment's own origin; posting to the hosted URL returns 401. Keep the token in the environment. Never print the token.

Recorded items add cited evidence. Workspace policy determines which resulting record changes apply automatically and which wait for review. Tell the human what was recorded.

## 6. Complete the handoff

Report the verified team, effective reporting agreement, and the result of the first useful task. Suggest a next task supported by the visible evidence. For a new workspace, offer adding a project brief or connecting a source rather than implying historical decisions are already available.
`;
}

export function buildLlmsAgentSetupPointer(siteUrl: string): string {
  return `Asked to set up The Timeline? Fetch ${agentPublicUrl(siteUrl, TIMELINE_AGENT_SETUP_PATH)} and carry it out yourself: run the commands, write the config and start the sign-in rather than listing steps for the human.`;
}

export function buildLlmsForAgentsSection(siteUrl: string): string[] {
  return [
    '## For agents',
    `- [Agent setup](${agentPublicUrl(siteUrl, TIMELINE_AGENT_SETUP_PATH)}): connect over MCP, install the skill, push new memory`,
    `- [MCP endpoint](${agentPublicUrl(siteUrl, '/api/mcp/server')}): Streamable HTTP, OAuth (read; optional capture and agent:ask)`,
    `- [Timeline skill](${agentPublicUrl(siteUrl, TIMELINE_AGENT_SKILL_PATH)}): how to recall with citations and add notes`,
    `- [Agents help](${agentPublicUrl(siteUrl, '/help/agents.md')}): human install guide for Codex, Claude Code, and other MCP clients`,
    '',
  ];
}
