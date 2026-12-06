export const AGENTS_HUB = {
  route: '/agents',
  kicker: 'Agents',
  title: 'Give agents the context to continue the work.',
  summary:
    'Connected agents carry context across sessions—recovering why a decision was made across your tools, doing their part, and leaving an attributed handoff note for the next teammate or agent.',
  seoTitle: 'AI agents and the shared work record',
  seoDescription:
    'Shared work memory for remote teams and their AI agents. Connected agents recover cited decisions, owners, and history, then leave attributed handoff notes for the next teammate or agent.',
  llmsSummary:
    'External agents recover permitted team context across sessions, do their work, and contribute attributed handoff notes. Connect through the shared setup command; exact permissions and configuration are in Help & setup.',
  reportIn: {
    index: '01',
    label: 'Read and write',
    title: 'Agents read the context, and they write updates.',
    body: 'An agent’s note becomes attributed evidence. It does not directly change a task, project or decision. A later answer can cite what the agent reported.',
  },
  example: {
    label: 'Example',
    title: 'An agent leaves the next step open.',
    body: 'The agent records its check and the unresolved field mapping. Mika can retrieve that note alongside Elena’s email and the earlier fallback decision.',
    boundary:
      'The check comes from the agent’s note. Customer confirmation and completed validation still need their own evidence.',
  },
  readOut: {
    index: '02',
    label: 'Read out',
    title: 'Agents read the same cited record.',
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
    title: 'Start free. Agents can read the record and add notes.',
    body: 'Create your workspace, then connect your agent.',
  },
} as const;
