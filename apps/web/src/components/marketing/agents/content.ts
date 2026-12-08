import { TIMELINE_HOSTED_MCP_TOOLS_LIST } from '@/lib/agent-install-content';

export const AGENTS_HUB = {
  route: '/agents',
  kicker: 'Agents',
  title: 'Stop making every agent reconstruct the work.',
  summary:
    'Your team’s decisions, progress and history can be a shared starting point for the next task. Connect an agent to retrieve that memory and contribute an attributed handoff.',
  seoTitle: 'Shared work memory for your AI agents',
  seoDescription:
    'Connect agents to shared memory from internal discussions, documents and tool activity. Retrieve decisions and history with sources, then add an authorized handoff.',
  llmsSummary:
    'Timeline maintains shared work memory from selected internal activity: connected records, history and background summaries. External agents retrieve permitted context over MCP and can add attributed notes through timeline.remember, ingest email or authenticated ingest webhooks. Reporting is on request or under an established scoped agreement; automatic context injection is not implied. One setup command supports compatible clients including Claude, ChatGPT, Cursor, Grok, OpenClaw and Hermes.',
  reportIn: {
    index: '01',
    label: 'Read and write',
    title: 'Leave what the next person needs to continue.',
    body: 'An agent’s note becomes cited evidence. It does not change canonical records. Notes count toward the accepted-sources meter.',
    paths: [
      {
        name: 'timeline.remember',
        body: 'Stores a cited note. OAuth capture is a separate consent checkbox, on by default, so remember works; uncheck it for a read-only grant.',
      },
      {
        name: 'Ingest email',
        body: 'Forward, CC or BCC mail to the team inbound address. The sending address must be a team member or an allowed sender.',
      },
      {
        name: 'Ingest webhook',
        body: 'Authenticated POST /api/webhooks/ingest accepts a tli_ bearer key or a one-time URL.',
      },
    ],
  },
  example: {
    label: 'Example',
    title: 'An agent leaves the remaining check visible.',
    body: 'Ask an authorized agent to record what changed, what it checked and what remains open. The note adds attributed evidence to the shared memory.',
    boundary:
      'Illustrative progress note. It records the agent’s observation; the validation result still needs its own evidence.',
  },
  readOut: {
    index: '02',
    label: 'Read out',
    title: 'Connect to the memory your team has captured.',
    body: 'Sign in, choose a team, and approve scopes in the browser. Static team keys (tla_) are a manual fallback and see team-visible data only.',
    endpoint: 'https://thetimeline.cc/api/mcp/server',
    toolsIntro: `The hosted server advertises seven tools: ${TIMELINE_HOSTED_MCP_TOOLS_LIST}.`,
    facts: [
      'timeline.ask needs a separate owner or admin agent:ask scope.',
      'The Timeline skill lives in plugins/timeline and is bundled for Codex and Claude Code.',
    ],
  },
  setupPrerequisite: {
    title: 'Account and team first',
    body: 'Paste the command into a compatible agent, sign in or create an account, name your team on Welcome if you are new, then choose your team and approve access. Invite-only accounts join an existing team with no separate workspace.',
    distinction:
      'Connecting an external agent does not import chat or email history and does not add third-party tools to The Timeline Agent. For those tools, use',
    mcpHref: '/integrations/mcp' as const,
    mcpLabel: 'Connect MCP tools for live lookups',
  },
  installGuide: {
    href: '/help/agents',
    label: 'Full agent install guide',
  },
  cta: {
    title: 'Try a decision your agent would otherwise investigate.',
    body: 'Capture one relevant internal source, connect your agent, then retrieve the decision and check its evidence.',
  },
  screenshot: {
    file: '19-agent-tools-dark.png',
    alt: 'Connections Agent tools showing the Timeline MCP endpoint other agents use to read this team.',
    caption:
      'Connect external agents through the Timeline MCP endpoint. The separate Agent MCP servers section adds live tools to The Timeline Agent.',
  },
} as const;
