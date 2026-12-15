export const AGENTS_HUB = {
  route: '/agents',
  kicker: 'AI agents',
  title: 'Stop making every agent reconstruct the work.',
  summary:
    'Your team’s decisions, progress and history become the starting point for the next task. A connected agent retrieves that memory and, when asked, adds an attributed handoff.',
  seoTitle: 'Shared work memory for your AI agents',
  seoDescription:
    'Connect agents to shared memory from internal discussions, documents and tool activity. Retrieve decisions and history with sources, then add an authorized handoff.',
  llmsSummary:
    'Timeline maintains shared work memory from selected internal activity: connected records, history and background summaries. External agents retrieve permitted context over MCP and can add attributed notes through timeline.remember, ingest email or authenticated ingest webhooks. Reporting is on request or under an established scoped agreement; automatic context injection is not implied. One setup command supports compatible clients including Claude, ChatGPT, Grok Build, Grok Bot, OpenClaw and Hermes.',
  why: {
    title: 'Why not just connect Claude to your tools?',
    lead: 'You can, and it will answer.',
    points: [
      {
        title: 'Reading a source is the easy part',
        body: 'A connected agent still has to find the right places, read the discussions and work out which decision holds before it starts the task. That takes time, tool calls and model context.',
      },
      {
        title: 'Timeline keeps the memory as work happens',
        body: 'Selected activity becomes connected records, history and sources that the next session can reuse. Background summaries can be pending or stale, so the sources stay one step away.',
      },
      {
        title: 'Keep the connectors you have',
        body: 'Your agent reaches Timeline over MCP, next to its other tools. MCP access alone does not put context into every session; the agent retrieves it for the task.',
      },
    ],
  },
  proof: {
    title: 'Start from the decision and its history.',
    body: [
      'Timeline keeps projects, tasks and decisions connected to their history and sources. Your agent retrieves what matters to its task, then opens the evidence behind it.',
      'Here, Claude recovers why the team is keeping the old importer and who owns the remaining validation.',
    ],
  },
  reportIn: {
    title: 'Leave what the next person needs to continue.',
    body: 'An agent’s note becomes attributed evidence. It does not directly change a task, project or decision. A later answer can cite what the agent reported.',
    when: 'Notes are saved on request, or under an established, scoped reporting agreement.',
  },
  example: {
    label: 'Example',
    title: 'An agent leaves the remaining check visible.',
    body: 'Ask an authorized agent to record what changed, what it checked and what remains open. The note adds attributed evidence to the shared memory.',
    boundary:
      'Illustrative progress note. It records the agent’s observation; the validation result still needs its own evidence.',
    rows: [
      { state: 'claim', label: 'New evidence', value: 'Agent note: smoke check passed' },
      { state: 'open', label: 'Still open', value: 'Priya’s backfill validation' },
      {
        state: 'accepted',
        label: 'Unchanged',
        value: 'Keep the old importer until validation passes',
      },
    ],
  },
  readOut: {
    title: 'Connect to the memory your team has captured.',
  },
  setupPrerequisite: {
    title: 'Account and team first',
    body: 'Paste the command into a compatible agent, sign in or create an account, name your team on Welcome if you are new, then choose your team and approve access. Invite-only accounts join an existing team with no separate workspace.',
  },
  setupSteps: ['Paste the command', 'Sign in and choose your team', 'Approve access'],
  installGuide: {
    href: '/help/agents',
    label: 'Full agent install guide',
  },
  cta: {
    title: 'Try a decision your agent would otherwise investigate.',
    body: 'Capture one relevant internal source, connect your agent, then retrieve the decision and check its evidence.',
  },
} as const;
