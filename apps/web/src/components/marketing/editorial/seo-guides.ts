import type { EditorialGuide } from '@/components/marketing/editorial/guide-types';

export const SEO_GUIDES = [
  {
    slug: 'decision-log-template',
    route: '/guides/decision-log-template',
    title: 'Why keep a decision log, and how to keep it current',
    shortTitle: 'Decision log',
    dates: { modified: '2026-11-30', reviewed: '2026-11-30' },
    summary:
      'A decision log records what was decided, why, who agreed and what changed later. Use it to recover the reasoning and check whether a choice still holds.',
    machineSummary:
      'A decision log records what was decided, why, who agreed and what changed later. Use it to recover the reasoning and check whether a choice still holds.',
    nativeConnectors: ['Slack', 'Telegram'],
    topics: ['decision log', 'decision log example', 'what is a decision log'],
    answer: {
      title: 'A decision has a history',
      body: 'A decision log records what you chose and why. It becomes useful when someone needs to understand whether that choice still holds.',
      checklist: [],
    },
    exampleTable: {
      heading: 'One decision, as the plan changes',
      intro: 'A pilot launch moves after a customer changes a requirement.',
      caption: 'Example decision history',
      columns: ['When', 'Choice', 'Why', 'Source'],
      rows: [
        [
          'Monday',
          'Launch the pilot on Friday',
          'The export is ready for testing',
          'Planning meeting',
        ],
        [
          'Wednesday',
          'Hold the customer launch',
          'Customer needs the accessibility review first',
          'Customer email',
        ],
        [
          'Thursday',
          'Keep the launch on hold',
          'Review still open; owner will confirm a new date',
          'Project channel',
        ],
      ],
    },
    context: [
      'A decision log records what you chose and why. It becomes useful when someone needs to understand whether that choice still holds.',
      'Capture the conversation that settles a decision. When a later message changes the plan, keep the new reason alongside the original one. The Timeline connects those sources to the work.',
    ],
    contextHeading: 'A decision has a history',
    workflowHeading: 'Try it with your team',
    workflowIntro: '',
    workflow: [
      {
        index: '01',
        title: 'Capture the choice',
        body: 'Connect the channel where the team decides, forward the relevant email, or add a note with the decision and its reason.',
        output: '',
      },
      {
        index: '02',
        title: 'Keep later changes connected',
        body: 'Eligible routine changes apply under your workspace policy and appear in history. Changes that need a decision wait in Approvals.',
        output: '',
      },
      {
        index: '03',
        title: 'Ask what holds now',
        body: 'Ask “Why did we change the pilot launch date?” Open the supporting messages from the answer in the web app.',
        output: '',
      },
    ],
    boundaries: [],
    diagram: {
      label: 'Decision history',
      query: 'Why did the pilot launch move?',
      sources: [
        {
          provider: 'Meetings',
          stamp: 'Monday',
          signal: 'The team agrees to a Friday pilot.',
        },
        {
          provider: 'Email',
          stamp: 'Wednesday',
          signal: 'The customer asks for an accessibility review before launch.',
        },
        {
          provider: 'Slack',
          stamp: 'Thursday',
          signal: 'The review is still open; Maya will confirm the new date.',
        },
      ],
      chronology: ['Friday agreed', 'New requirement captured', 'Launch held'],
      answerTitle: 'The review changed the plan',
      answerBody:
        'Friday was the original target. The customer later required an accessibility review, which is still open. Maya is confirming a new date.',
      citations: ['[1]', '[2]', '[3]'],
    },
    limitations: [],
    faqs: [
      {
        question: 'Do I need an ADR as well?',
        answer:
          'An architecture decision record explains a software design choice in depth. Keep it in the repository; a work record can connect that choice to the conversations and delivery changes around it.',
      },
      {
        question: 'Does every discussion become a decision?',
        answer:
          'No. A suggestion or disagreement is not a settled choice. Captured evidence and accepted records remain distinguishable.',
      },
    ],
    relatedRoutes: [
      '/guides/track-action-items-meetings-slack-email',
      '/guides/what-is-a-company-brain',
    ],
    screenshots: [
      {
        file: '11-timeline-dark.png',
        alt: 'The Timeline chronology with messages, notes, documents and code activity in order.',
        caption: 'Keep the original decision and the conversations that changed it together.',
      },
    ],
    cta: {
      title: 'Start with one piece of work.',
      body: 'Connect a source or add a note, then ask about a real project.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'slack',
  },
  {
    slug: 'what-is-a-company-brain',
    route: '/guides/what-is-a-company-brain',
    title: 'What is a company brain?',
    shortTitle: 'What is a company brain',
    summary:
      'A shared place for the context your team and its agents need: what you know, what you decided, and where the work stands.',
    machineSummary:
      'A shared place for the context your team and its agents need: what you know, what you decided, and where the work stands.',
    nativeConnectors: ['Slack'],
    topics: [
      'company brain',
      'company brain ai',
      'what is a company brain',
      'how to build a company brain',
      'gbrain',
    ],
    answer: {
      title: 'Shared context that survives the next handoff',
      body: 'Policies, product notes, customer conversations and project decisions all carry company knowledge. A useful company brain makes the relevant context available when someone needs it.',
      checklist: [],
    },
    context: [
      'Policies, product notes, customer conversations and project decisions all carry company knowledge. A useful company brain makes the relevant context available when someone needs it.',
      'Reference documents explain how things should work. Captured activity explains what happened and what changed. The Timeline brings both into a workspace people and agents can ask.',
    ],
    contextHeading: 'Shared context that survives the next handoff',
    figure: {
      kind: 'memory-vs-search',
      heading: 'Search finds what was written. A record keeps what was decided.',
      intro:
        'A company brain built on search returns the closest matches and leaves you to work out which one still holds. Timeline keeps decisions, owners and open work as records with their history, so accepted changes, pending changes and claims in a source stay distinct.',
    },
    workflowHeading: 'Try it with your team',
    workflowIntro: '',
    workflow: [
      {
        index: '01',
        title: 'Start with a question people repeat',
        body: 'Choose a live project or customer. Add a useful reference document and connect the conversation where work changes.',
        output: '',
      },
      {
        index: '02',
        title: 'Let the record grow with the work',
        body: 'New captured messages and provider activity add context. Eligible routine changes apply under your workspace policy and appear in history. Changes that need a decision wait in Approvals.',
        output: '',
      },
      {
        index: '03',
        title: 'Use the same context across people and agents',
        body: 'Ask in the web app or connect an AI agent through MCP. Each person and agent sees the records their access permits.',
        output: '',
      },
    ],
    boundaries: [],
    diagram: {
      label: 'Sources to the answer',
      query: 'Who owns SSO validation, and what did we decide?',
      sources: [
        {
          provider: 'Slack',
          stamp: 'Monday',
          signal: 'Priya owns the next SSO validation run.',
        },
        {
          provider: 'Meetings',
          stamp: 'Tuesday',
          signal: 'The team accepts a limited rollout.',
        },
        {
          provider: 'Email',
          stamp: 'Tuesday',
          signal: 'Customer repeats the SSO requirement.',
        },
      ],
      chronology: [
        'Priya owns the next SSO validation run.',
        'The team accepts a limited rollout.',
        'Customer repeats the SSO requirement.',
      ],
      answerTitle: 'Owner and decision, each with a source.',
      answerBody:
        'A company brain that cannot cite those two facts is a document pile. Search can still help you find the handbook that explains SSO.',
      citations: ['01', '02', '03'],
    },
    limitations: [
      'A connection only contributes its supported, selected sources. Missing activity is not proof that nothing happened.',
    ],
    faqs: [
      {
        question: 'Is a wiki a company brain?',
        answer:
          'It can be part of one. A wiki is useful for maintained reference material; changing conversations and delivery history add another kind of context.',
      },
      {
        question: 'How does GBrain fit?',
        answer:
          'GBrain provides shared context through files, retrieval and ingestion workflows, with self-hosted and hosted options. The Timeline centres the ongoing record of people, projects, tasks and decisions. See the GBrain comparison for the practical differences.',
      },
    ],
    relatedRoutes: ['/guides/decision-log-template', '/guides/shared-team-memory-for-claude-code'],
    screenshots: [
      {
        file: '11-timeline-dark.png',
        alt: 'The Timeline chronology with messages, notes, documents and code activity in order.',
        caption:
          'Selected conversations, documents, and tool activity land on one chronology, each with who said it, where, and when.',
      },
    ],
    cta: {
      title: 'Start with one piece of work.',
      body: 'Connect a source or add a note, then ask about a real project.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'slack',
  },
  {
    slug: 'shared-team-memory-for-claude-code',
    route: '/guides/shared-team-memory-for-claude-code',
    title: 'Give Claude Code the context behind the work',
    shortTitle: 'Claude Code team memory',
    summary:
      'An internal decision happens outside the repository. Claude retrieves its history from shared work memory, works on the change, and leaves an authorized note the next teammate or agent can use.',
    machineSummary:
      'An internal decision happens outside the repository. Claude retrieves its history from shared work memory, works on the change, and leaves an authorized note the next teammate or agent can use.',
    nativeConnectors: ['Slack'],
    topics: ['claude code shared memory', 'claude code team memory'],
    answer: {
      title: 'From a decision to the next agent',
      body: 'Repository instructions explain how to work in the codebase. Shared work context explains why a change matters, who owns it and what happened since the last session.',
      checklist: [],
    },
    context: [
      'Repository instructions explain how to work in the codebase. Shared work context explains why a change matters, who owns it and what happened since the last session.',
      'Keep coding conventions in the repository. Connect Claude Code to the same Timeline workspace your team uses for internal discussions, tasks and decisions.',
    ],
    contextHeading: 'From a decision to the next agent',
    workflowHeading: 'Try it with your team',
    workflowIntro: '',
    workflow: [
      {
        index: '01',
        title: 'Connect Claude Code',
        body: 'Follow the Claude Code instructions in agent setup and authorize the intended workspace. Start with a known project so you can check the connection.',
        output: '',
        more: {
          href: '/help/agents',
          label: 'Set up Claude Code',
        },
      },
      {
        index: '02',
        title: 'Retrieve the decision',
        body: 'Ask Claude why the team required screen-reader support for the export. Retrieve the decision and its history, then inspect the supporting discussion before changing the implementation.',
        output: '',
      },
      {
        index: '03',
        title: 'Leave a useful progress note',
        body: 'With capture permission, ask Claude to save what changed, what it verified, and what remains open. A progress note adds evidence; it does not itself change a task’s status.',
        output: '',
      },
      {
        index: '04',
        title: 'Continue from another session',
        body: 'A teammate or another connected agent can retrieve that note with the earlier decision, subject to workspace visibility.',
        output: '',
      },
    ],
    boundaries: [],
    diagram: {
      label: 'Agent handoff',
      query: 'What should the next engineer know about export accessibility?',
      sources: [
        {
          provider: 'Slack',
          stamp: 'Team decision',
          signal: 'The team requires screen-reader support before the pilot.',
        },
        {
          provider: 'GitHub',
          stamp: 'Implementation',
          signal: 'The accessibility changes are in a pull request.',
        },
        {
          provider: 'Documents',
          stamp: 'Progress note',
          signal: 'Keyboard checks passed. Screen-reader testing is still open.',
        },
      ],
      chronology: ['Recover the requirement', 'Do the work', 'Record progress'],
      answerTitle: 'The change is ready for accessibility testing',
      answerBody:
        'The team’s accessibility decision explains the change. The pull request contains the implementation. The progress note identifies the remaining screen-reader check for the next engineer.',
      citations: ['[1]', '[2]', '[3]'],
    },
    limitations: [
      'Agents can only retrieve records visible to their authorized workspace identity.',
    ],
    faqs: [
      {
        question: 'Why not connect Claude directly to Slack and GitHub?',
        answer:
          'Direct connectors give Claude sources to investigate. Timeline maintains connected projects, tasks, decisions and source-linked history for the team and its agents to reuse. Claude selects the relevant memory for its task and can expand the sources. MCP access alone does not inject context automatically into every session.',
      },
      {
        question: 'Should I put this in CLAUDE.md?',
        answer:
          'Keep shared coding instructions in the repository. Claude Code’s instruction-file loading depends on its configuration; do not assume it always loads both CLAUDE.md and AGENTS.md. Timeline holds work context from beyond the repository.',
      },
      {
        question: 'Can I connect read-only?',
        answer:
          'Yes. Review the permissions when authorizing the connection and disable capture if the agent should only read. Agent setup explains the available scopes.',
      },
    ],
    relatedRoutes: [
      '/guides/what-is-a-company-brain',
      '/guides/search-slack-and-google-drive-together',
    ],
    screenshots: [
      {
        file: '19-agent-tools-dark.png',
        alt: 'Connect your agent screen with Timeline MCP tools and permission scopes.',
        caption:
          'Claude Code and Codex connect through the same hosted MCP URL. Capture is a separate consent checkbox; uncheck it for a read-only grant.',
      },
    ],
    cta: {
      title: 'Start with one piece of work.',
      body: 'Connect a source or add a note, then ask about a real project.',
      label: 'Start free',
      href: '/sign-up',
    },
  },
] as const satisfies readonly EditorialGuide[];
