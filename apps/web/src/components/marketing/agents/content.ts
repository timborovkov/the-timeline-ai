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
    'Timeline maintains shared work memory from selected internal activity: connected records, history and background summaries. External agents retrieve permitted context over MCP and can add attributed notes through timeline.remember, ingest email or authenticated ingest webhooks. Reporting is on request or under an established scoped agreement; automatic context injection is not implied. One setup command supports compatible clients including Claude, ChatGPT, Grok Build, Grok Bot, OpenClaw and Hermes.',
  reportIn: {
    index: '01',
    label: 'Read and write',
    title: 'Leave what the next person needs to continue.',
    body: 'An agent’s note becomes attributed evidence. It does not directly change a task, project or decision. A later answer can cite what the agent reported.',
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
  },
  setupPrerequisite: {
    title: 'Account and team first',
    body: 'Paste the command into a compatible agent, sign in or create an account, name your team on Welcome if you are new, then choose your team and approve access. Invite-only accounts join an existing team with no separate workspace.',
  },
  installGuide: {
    href: '/help/agents',
    label: 'Full agent install guide',
  },
  cta: {
    title: 'Try a decision your agent would otherwise investigate.',
    body: 'Capture one relevant internal source, connect your agent, then retrieve the decision and check its evidence.',
  },
} as const;
