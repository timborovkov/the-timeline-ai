import type { EditorialGuide } from '@/components/marketing/editorial/content';

export const SEO_GUIDES = [
  {
    slug: 'decision-log-template',
    route: '/guides/decision-log-template',
    title: 'Decision log template: what a decision log is, with examples',
    shortTitle: 'Decision log',
    summary:
      'A decision log is a dated list of choices: the decision, date, owner, rationale, alternatives, source, and status. Spreadsheets die when nobody updates them. The Timeline keeps the same fields on a decision object linked to captured Slack, Telegram, email, calls, Notion, and HubSpot.',
    machineSummary:
      'A decision log records the decision, date, owner, rationale, alternatives, source, and status. The Timeline stores that as a decision object with statuses draft, proposed, accepted, and rejected, linked to captured Slack, Telegram, email, calls, selected Notion pages, and selected HubSpot pipeline changes. Ask: what did we decide about X and why.',
    nativeConnectors: ['Slack', 'Telegram'],
    topics: [
      'decision log template',
      'decision log',
      'decision log example',
      'what is a decision log',
    ],
    answer: {
      title: 'A dated list of choices, each with a source.',
      body: 'A decision log is the memory of what was settled, not a task list. Each entry captures the decision, the date, the owner, the rationale, the alternatives that were actually considered, a source, and a status. The Timeline stores that as a decision object whose status is draft, proposed, accepted, or rejected, with a link back to the captured evidence.',
      checklist: [
        'Decision: the choice in one sentence.',
        'Date, owner, rationale, and the alternatives actually considered.',
        'A source the next person can open.',
        'Status: draft, proposed, accepted, or rejected.',
      ],
    },
    fields: {
      heading: 'What each entry should capture.',
      intro:
        'These seven fields are the log. If one is missing, the next person has to reconstruct the debate.',
      items: [
        {
          label: 'Decision',
          body: 'One sentence for the choice itself. Not the discussion around it.',
        },
        {
          label: 'Date',
          body: 'When it was settled, in the team timezone. “Recently” is not a date.',
        },
        {
          label: 'Owner',
          body: 'Who owns the choice. Timeline stores this as the decision object’s owner.',
        },
        {
          label: 'Rationale',
          body: 'Why this option won. On The Timeline that reason lives in the cited source and the object body, not a hidden column.',
        },
        {
          label: 'Alternatives',
          body: 'Options that were actually considered and rejected. Keep them visible so the debate does not restart.',
        },
        {
          label: 'Source',
          body: 'The Slack thread, Telegram message, email, call, Notion page, or HubSpot change that supports the row.',
        },
        {
          label: 'Status',
          body: 'Draft, proposed, accepted, or rejected. That is the decision-object vocabulary. Do not invent extra columns.',
        },
      ],
    },
    exampleTable: {
      heading: 'A filled log, not a blank form.',
      intro:
        'Three fictional Acme Labs rows. They show the seven fields filled, not a blank form to copy.',
      caption: 'Fictional Acme Labs decision log. Not customer data.',
      columns: ['Decision', 'Date', 'Owner', 'Rationale', 'Alternatives', 'Source', 'Status'],
      rows: [
        [
          'Keep the Northstar rollout limited until SSO validation finishes',
          '12 Nov 2026',
          'Priya Chen',
          'The customer required SSO before a wider launch',
          'Broad Friday launch; delay the release',
          'Slack #acme-rollout',
          'Accepted',
        ],
        [
          'Use Harbor Payments for the invoice flow',
          '14 Nov 2026',
          'Maya Ortiz',
          'Harbor had already passed security review; an in-house build would slip the pilot',
          'Build invoicing in-house; delay billing',
          'Vendor review call',
          'Accepted',
        ],
        [
          'Hold the Friday customer send',
          '18 Nov 2026',
          'Avery Kim',
          'A voice note recorded SSO as still the blocker',
          'Send anyway with a caveat',
          'Telegram launch group',
          'Proposed',
        ],
      ],
    },
    context: [
      'A spreadsheet starts complete and then goes stale. The next person inherits the outcome without the reason, then reopens the same debate.',
      'The Timeline captures later Slack, Telegram, email, and calls onto the chronology with a source link. Selected Notion pages and HubSpot pipeline changes join as cited evidence. Explicit decision language can become a decision object. Ask: what did we decide about X and why.',
    ],
    contextHeading: 'The log dies when nobody updates it.',
    comparison: {
      title: 'A sheet you maintain versus a record that keeps its source',
      intro:
        'Keep a running list of product and delivery choices in The Timeline. Write an architecture decision record when the choice is a software design with a longer life than a chat thread.',
      columns: ['Hand-maintained log', 'Architecture decision record', 'The Timeline'],
      rows: [
        {
          feature: 'How it updates',
          cells: [
            'Someone remembers to paste the next row',
            'People edit the document on purpose',
            'Captured conversations and selected tools land with a source link',
          ],
        },
        {
          feature: 'Source',
          cells: [
            'A pasted link, if someone kept it',
            'The document itself',
            'Slack, Telegram, email, a call, a selected Notion page, or a HubSpot pipeline change',
          ],
        },
        {
          feature: 'Canonical writes',
          cells: [
            'Whoever can edit the sheet',
            'The architecture review path you already use',
            'Eligible updates apply under policy; the rest wait in Approvals',
          ],
        },
        {
          feature: 'Ask later',
          cells: [
            'Search the document, if it is current',
            'Read the ADR set',
            'Ask what we decided about X and why, then open every citation',
          ],
        },
      ],
    },
    workflowHeading: 'Keep the log on the chronology.',
    workflowIntro:
      'Capture the conversations, add the written or deal evidence, ask the question, then review canonical writes.',
    workflow: [
      {
        index: '01',
        title: 'Capture where the choice was spoken',
        body: 'Connect Slack, bind Telegram, forward email, or use an authorized transcript. Confirm a known message appears. Older threads are not imported.',
        more: { href: '/how-it-works', label: 'How capture works' },
        output: 'A source the next person can open.',
      },
      {
        index: '02',
        title: 'Add the written brief or the deal evidence',
        body: 'Selected Notion pages and HubSpot pipeline changes join as cited evidence. They do not invent the decision row.',
        more: { href: '/integrations/notion', label: 'Notion capture' },
        output: 'The extra sources the spoken decision still needs.',
      },
      {
        index: '03',
        title: 'Ask what you decided, and why',
        body: 'In Ask, use a question such as “what did we decide about X and why.” Name the project and the dates. Require the decision, owner, alternatives, status, and a citation. Mark unknown fields instead of guessing.',
        output: 'A draft list with gaps visible.',
      },
      {
        index: '04',
        title: 'Open the source behind each row',
        body: 'A later message can reverse the earlier call. Rejected alternatives belong with the decision so the debate does not restart from scratch.',
        output: 'A checked reason, not a rumour.',
      },
      {
        index: '05',
        title: 'Let Approvals hold canonical writes',
        body: 'A decision object has owner and status draft, proposed, accepted, or rejected. A cited answer does not approve a proposed change by itself.',
        more: { href: '/how-it-works', label: 'How Approvals work' },
        output: 'A decision object with cited activity.',
      },
    ],
    boundaries: [
      {
        provider: 'Slack',
        role: 'Where many choices are spoken',
        includes: 'Messages and threads captured from selected channels.',
        boundary:
          'Connect and activate only sources you can share. After capture, Timeline visibility governs access; it does not mirror every reader’s Slack membership.',
        more: { href: '/integrations/slack', label: 'Slack capture setup' },
      },
      {
        provider: 'Telegram',
        role: 'Work-group capture',
        includes:
          'Bound group messages, files, images, audio, and voice memos sent after the group is linked.',
        boundary: 'Capture starts after the group is linked. Telegram channels cannot be bound.',
        more: {
          href: '/guides/telegram-summary-bot-for-work-groups',
          label: 'Telegram bind steps',
        },
      },
      {
        provider: 'Meetings',
        role: 'Spoken decisions on calls',
        includes: 'Captured meeting transcripts and notes.',
        boundary:
          'Use an authorized transcript or a consent-gated meeting bot. A transcript can misattribute a speaker or miss a later correction.',
      },
      {
        provider: 'Email',
        role: 'Written commitments that settle a choice',
        includes: 'Email deliberately forwarded, CCed or BCCed to the team address.',
        boundary:
          'Timeline does not automatically read your whole inbox. Check recipients and source visibility before forwarding.',
      },
      {
        provider: 'Notion',
        role: 'The written brief beside the conversation',
        includes:
          'Current text of selected pages and later observed changes to those pages or database rows.',
        boundary:
          'Share pages or database sources and have a team admin activate capture. Notion is not a second decision-object writer.',
        more: { href: '/integrations/notion', label: 'Notion capture' },
      },
      {
        provider: 'HubSpot',
        role: 'Deal stage evidence',
        includes:
          'Deal identity, name, URL, selected pipeline, current stage, and associated company identities from a selected pipeline.',
        boundary:
          'Import a selected pipeline onto a board. HubSpot remains the pipeline. HubSpot does not create the decision object.',
        more: { href: '/integrations/hubspot', label: 'HubSpot capture' },
      },
    ],
    diagram: {
      label: 'Illustrative example · fictional team',
      query: 'What did we decide about the Northstar rollout, and why?',
      sources: [
        {
          provider: 'Slack',
          stamp: '12 Nov',
          signal: 'Priya keeps the rollout limited until SSO validation.',
        },
        {
          provider: 'Email',
          stamp: '12 Nov',
          signal: 'Customer requires SSO before a wider launch.',
        },
        {
          provider: 'Meetings',
          stamp: '14 Nov',
          signal: 'Maya chooses Harbor Payments over an in-house build.',
        },
      ],
      chronology: [
        'Priya keeps the rollout limited until SSO validation.',
        'Customer requires SSO before a wider launch.',
        'Maya chooses Harbor Payments over an in-house build.',
      ],
      answerTitle: 'Two accepted decisions, each with a source.',
      answerBody:
        'The limited rollout is an accepted product call. The vendor choice is a separate accepted row. Neither row is an architecture decision record.',
      citations: ['01', '02', '03'],
    },
    interpretation: {
      title: 'Ask the record. Do not maintain a second sheet.',
      body: [
        'If a row has no owner or no source, it is a rumour. Keep rejected alternatives visible. The Timeline holds the decision object next to the captured Slack, Telegram, email, call, Notion page, or HubSpot change.',
      ],
    },
    limitations: [
      'Uncaptured Slack threads, Telegram groups, email, and calls never appear in Timeline.',
      'A decision object is not a project-governance register and not an ADR.',
      'Timeline statuses are draft, proposed, accepted, and rejected. Owner is a field on the object, separate from the review queue.',
      'A cited answer can list decisions; it does not approve a proposed change by itself. Notion and HubSpot contribute evidence; they do not silently rewrite the decision object.',
    ],
    faqs: [
      {
        question: 'What is a decision log?',
        answer:
          'A dated list of choices, each with the decision, date, owner, rationale, alternatives actually considered, a source, and a status. It is the memory of what was settled, not a task list.',
      },
      {
        question: 'Does The Timeline fill the log from Slack and Telegram automatically?',
        answer:
          'After selected Slack channels or a bound Telegram group are linked, later messages land with a source link. Explicit decision language can become a decision-object proposal.',
        more: { href: '/how-it-works', label: 'How capture and review work' },
      },
      {
        question: 'Do Notion and HubSpot write the decision row?',
        answer:
          'Selected Notion pages and selected HubSpot pipeline changes land as cited evidence with source links. They do not silently write the decision object.',
        more: { href: '/integrations/notion', label: 'Notion capture' },
      },
      {
        question: 'When should I write an ADR instead?',
        answer:
          'When the choice is a software architecture decision that needs context, consequences, and a longer life than a chat thread. See adr.github.io. Keep product, vendor, and delivery choices on the decision object.',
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
        caption:
          'The conversation that settled the choice sits on the chronology, so the decision object can point at that source instead of a pasted link that later dies.',
      },
      {
        file: '32-ask-handoff-dark.png',
        alt: 'Ask handoff brief with numbered citations and a source card.',
        caption:
          'Ask “what did we decide about X and why.” Open every citation before you treat the row as settled.',
      },
      {
        file: '29-approvals-dark.png',
        alt: 'Approvals queue of proposed tasks, dates and record changes.',
        caption: 'Proposed canonical writes wait in Approvals until someone accepts them.',
      },
    ],
    cta: {
      title: 'Ask one decision you already know.',
      body: 'Connect a channel you can share, ask what you decided about it and why, then open the source behind the answer.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'slack',
  },
  {
    slug: 'what-is-a-company-brain',
    route: '/guides/what-is-a-company-brain',
    title: 'What is a company brain, and how to build one',
    shortTitle: 'What is a company brain',
    summary:
      'A company brain is shared context people and AI agents can trust: who owns what, what was decided, and what changed, with sources. The Timeline is the work-record shape of that: captured conversations and tools, cited answers, and a review path.',
    machineSummary:
      'Defines a company brain, compares a documentation wiki, enterprise search and a self-updating work record, and places The Timeline as the work-record shape with citations and approvals, not a wiki or a search layer across hundreds of apps.',
    nativeConnectors: ['Slack'],
    topics: [
      'company brain',
      'company brain ai',
      'what is a company brain',
      'how to build a company brain',
    ],
    answer: {
      title: 'Shared context with owners, decisions, and sources.',
      body: 'A company brain is the context a team and its agents use to answer who owns what, what was decided, and what changed. Those answers only help if they point at evidence the reader is allowed to see. A wiki holds pages people edit. Enterprise search finds files across many apps. The Timeline is a work record that updates from selected Slack, Telegram, email, calls, and native tools, then answers with citations.',
      checklist: [
        'Name the questions the brain must answer: owners, decisions, recent changes.',
        'Pick sources you can share, not every app you can name.',
        'Set who can see captured evidence after it lands.',
        'Decide what applies automatically and what waits in Approvals.',
      ],
    },
    context: [
      'People looking for a company brain, or company brain AI, usually want one place agents can read. The product shape still matters.',
      'Build from sources you can share. Visibility and review are part of the design. The Timeline is that work-record shape. It is not a wiki and not a search layer across hundreds of apps.',
    ],
    contextHeading: 'A company brain has to answer with sources.',
    comparison: {
      title: 'Three shapes of a company brain',
      intro:
        'Choose the shape that matches the question. The Timeline is the work record, with citations.',
      columns: ['Wiki', 'Enterprise search', 'The Timeline'],
      rows: [
        {
          feature: 'Job',
          cells: [
            'Edit a durable page: procedures, specs, runbooks',
            'Find a file or message across many apps',
            'Who owns the work, what was decided, and what changed',
          ],
        },
        {
          feature: 'How it updates',
          cells: [
            'People maintain pages on purpose',
            'Indexes connected apps with permission-aware retrieval',
            'Captured conversations and selected tools, in time order',
          ],
        },
        {
          feature: 'Agents',
          cells: [
            'Read the pages you keep current',
            'Search the catalog the product indexes',
            'Ask the same record the team can see, with citations',
          ],
        },
        {
          feature: 'Review',
          cells: [
            'Page history and editors',
            'Source-system permissions',
            'Eligible updates apply under policy; the rest wait in Approvals',
          ],
        },
      ],
    },
    workflowHeading: 'Build the work-record shape.',
    workflowIntro:
      'Pick sources, set visibility, connect agents to the same record, and keep review in the open.',
    workflow: [
      {
        index: '01',
        title: 'Pick the shape you actually need',
        body: 'Use a wiki when people should maintain durable pages. Use enterprise search when the job is finding material across a large app catalog. Use The Timeline when you need what changed and who decided, with the message behind it.',
        output: 'A chosen shape, not a blend of all three.',
      },
      {
        index: '02',
        title: 'Give agents the facts they cannot invent',
        body: 'Agents need owners, decisions, and recent changes, each with a source. A wiki page can state a policy. Search can find a file. A work record can show when the policy changed and which message settled it.',
        output: 'A short list of questions the brain must answer.',
      },
      {
        index: '03',
        title: 'Pick sources',
        body: 'Start with the channels, inboxes, and tools where the work already happens. Activate only what the intended readers may see. Connection alone does not import every past file or thread.',
        output: 'An explicit source boundary.',
      },
      {
        index: '04',
        title: 'Set visibility',
        body: 'After capture, Timeline visibility (team, private, or specific people) governs who can retrieve the evidence. It does not copy every reader’s membership in Slack or Drive. Private notes stay out of team answers.',
        output: 'A visibility rule per source.',
      },
      {
        index: '05',
        title: 'Decide who reviews changes',
        body: 'Set what applies automatically and what needs a person. Agents may add cited notes; they do not silently rewrite the canonical record.',
        more: { href: '/how-it-works', label: 'How Approvals work' },
        output: 'A review path the team can explain.',
      },
      {
        index: '06',
        title: 'Connect people and agents to the same record',
        body: 'Connect people and agents to the same cited work record. Coding agents use the bundled plugin so they read the same workspace.',
        more: {
          href: '/guides/shared-team-memory-for-claude-code',
          label: 'Shared team memory for Claude Code',
        },
        output: 'One record for the team and its agents.',
      },
    ],
    boundaries: [
      {
        provider: 'Slack',
        role: 'Conversation and decision trail',
        includes: 'Messages and threads captured from selected channels.',
        boundary:
          'Connect and activate only sources you can share. After capture, Timeline visibility governs access; it does not mirror every reader’s Slack membership.',
      },
      {
        provider: 'Documents',
        role: 'Durable pages people maintain',
        includes:
          'Uploaded documents and selected Drive or Notion captures when those connectors are active.',
        boundary:
          'A document in Timeline is captured evidence, not a wiki you edit in place. Historical Drive files are not enumerated on connect.',
      },
      {
        provider: 'Email',
        role: 'Written commitments',
        includes: 'Email deliberately forwarded, CCed or BCCed to the team address.',
        boundary:
          'The Timeline does not automatically read your whole inbox. Check recipients and source visibility before forwarding.',
      },
    ],
    diagram: {
      label: 'Illustrative example · fictional team',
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
    interpretation: {
      title: 'Choose the shape that matches the question.',
      body: [
        'If people need to edit a durable page, use a wiki. If they need to find a file across many apps, use enterprise search. If they need what changed and who decided, with the message behind it, use The Timeline.',
      ],
    },
    limitations: [
      'The Timeline does not replace a documentation wiki or an enterprise search product.',
      'Capture is limited to sources you activate and evidence the reader can see.',
      'Suda and Glean publish different products; read the cited compare pages before treating them as interchangeable.',
      'An agent with a Timeline connection does not automatically import Slack, email, or other tools.',
    ],
    faqs: [
      {
        question: 'What is a company brain?',
        answer:
          'Shared context people and AI agents can query for owners, decisions, and recent changes, with sources. The implementation may be a wiki, enterprise search, a work record, or some mix you assemble yourself.',
      },
      {
        question: 'Is The Timeline a company brain AI?',
        answer:
          'It is a shared work record that people and agents can ask, with citations. That is one way to build a company brain. It is not a wiki and not a search layer across hundreds of apps.',
      },
      {
        question: 'How do I build a company brain?',
        answer:
          'Pick the shape, pick sources, set visibility, and decide who reviews changes. Then connect agents so they read the same record under the same access rules.',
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
      title: 'Start with one project’s record.',
      body: 'Connect a channel you can share, ask who owns the current work and what was decided, and open every citation.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'slack',
  },
  {
    slug: 'shared-team-memory-for-claude-code',
    route: '/guides/shared-team-memory-for-claude-code',
    title: 'Shared team memory for Claude Code',
    shortTitle: 'Claude Code team memory',
    summary:
      'Claude Code remembers project instructions in CLAUDE.md and local auto memory. Shared team memory for decisions, owners, and recent changes lives in The Timeline, which Claude Code and Codex can both read.',
    machineSummary:
      'Explains Claude Code CLAUDE.md and auto memory, their limits across teammates and tools, and how the bundled Timeline plugin uses OAuth so Claude Code and Codex share the same cited work record.',
    nativeConnectors: ['Slack'],
    topics: ['claude code shared memory', 'claude code team memory'],
    answer: {
      title: 'Share work context, not the codebase’s memory files.',
      body: 'Claude Code loads CLAUDE.md (and AGENTS.md when present) plus auto memory notes it writes for that repository. Teammates and other tools do not see auto memory. For decisions, owners, and recent changes, connect Claude Code and Codex to the same Timeline workspace with the bundled plugin and OAuth.',
      checklist: [
        'Keep coding standards in CLAUDE.md.',
        'Treat auto memory as local to that Claude Code project.',
        'Put owners, decisions, and recent changes in The Timeline.',
        'Connect Claude Code and Codex with the bundled plugin and OAuth.',
      ],
    },
    context: [
      'Claude Code shared memory usually means “can the next teammate’s agent see what mine learned?” CLAUDE.md in git can share instructions. Auto memory cannot. Neither is a work record of Slack, email, or calls.',
      'The Timeline is team work context: captured activity with citations. It is not Claude Code’s code memory and not a dump of the repository.',
    ],
    contextHeading: 'CLAUDE.md is instructions. Auto memory is local.',
    comparison: {
      title: 'Where each kind of memory belongs',
      intro:
        'Keep coding standards next to the code. Keep living work context in The Timeline so Codex can read the same record.',
      columns: ['CLAUDE.md', 'Auto memory', 'The Timeline'],
      rows: [
        {
          feature: 'What it holds',
          cells: [
            'Instructions you write: commands, conventions, repo notes',
            'Notes Claude writes for itself: preferences, corrections, some project context',
            'Owners, decisions, and recent changes, with sources',
          ],
        },
        {
          feature: 'Who sees it',
          cells: [
            'Anyone who clones the repo, if it is committed',
            'That Claude Code project on that machine, including worktrees of the same repo',
            'Workspace members, and agents connected with the member’s access',
          ],
        },
        {
          feature: 'Codex or Cursor',
          cells: [
            'Only if the file is in the repo',
            'No. They do not read MEMORY.md',
            'Yes, through the same hosted MCP connection',
          ],
        },
        {
          feature: 'Slack, email, calls',
          cells: [
            'Only if someone pasted them in, which is the wrong place',
            'No',
            'Yes, when those sources are captured and visible',
          ],
        },
      ],
    },
    workflowHeading: 'Connect Claude Code to the work record.',
    workflowIntro:
      'Install the bundled plugin, complete OAuth, then read with timeline.search and optionally remember cited notes.',
    workflow: [
      {
        index: '01',
        title: 'See what Claude Code remembers',
        body: 'Each session starts with a fresh context window. CLAUDE.md files are instructions you write: user-level, project-level in git, or local. Claude can read AGENTS.md in place of CLAUDE.md. Auto memory is notes Claude writes for itself, stored per repository under ~/.claude/projects, shared across worktrees of that repo, loaded from MEMORY.md up to the first 200 lines or 25KB. Anthropic’s current memory docs own those details.',
        output: 'A clear split between instructions, local auto memory, and team work context.',
      },
      {
        index: '02',
        title: 'Name the limits across teammates and tools',
        body: 'A teammate cloning the repo gets CLAUDE.md. They do not get your auto memory directory. Codex, Cursor, and ChatGPT do not read Claude Code’s MEMORY.md. A Slack decision is absent unless someone pasted it into CLAUDE.md.',
        output: 'A list of what stays local to one agent.',
      },
      {
        index: '03',
        title: 'Share decisions, owners, and recent changes',
        body: 'The shared layer is who owns the work, what was decided, and what changed, with sources. That is not code, not coding standards, and not Claude’s personal preferences. Keep those in CLAUDE.md or auto memory.',
        output: 'A short contract for team memory.',
      },
      {
        index: '04',
        title: 'Connect Claude Code and Codex to The Timeline',
        body: 'Install the bundled Timeline plugin from this repository. For Claude Code: claude plugin marketplace add timborovkov/the-timeline-ai then claude plugin install timeline@timeline. Restart, start a new conversation, and complete browser OAuth: sign in, choose the team, review scopes. Codex uses the matching marketplace plugin and the same hosted MCP URL. Repository install is not an Anthropic or OpenAI marketplace listing.',
        output: 'Two coding agents authorized on the same workspace.',
      },
      {
        index: '05',
        title: 'Read context and add notes',
        body: 'Use timeline.search, timeline.get, and timeline.subject to read visible evidence. Use timeline.remember to store a cited note; it does not change canonical records. Capture is a separate consent checkbox, on by default. Uncheck it for a read-only grant. timeline.ask is a separate owner/admin agent:ask scope for paid, proposal-only Timeline agent turns.',
        output: 'A read path, an optional remember path, and a read-only option.',
      },
      {
        index: '06',
        title: 'Keep the privacy boundary',
        body: 'OAuth acts as the consenting member in the selected team. The agent sees only what that member can see, including private or specifically shared items they already can access. Static team keys are a manual fallback and see team-visible data only. Revoke the grant from Connect your agent.',
        output: 'An agent that cannot outrun its member’s access.',
      },
    ],
    boundaries: [
      {
        provider: 'Slack',
        role: 'Team conversation the agent may retrieve',
        includes: 'Messages and threads captured from selected channels.',
        boundary:
          'Connect and activate only sources you can share. After capture, Timeline visibility governs access; it does not mirror every reader’s Slack membership.',
      },
      {
        provider: 'Meetings',
        role: 'Spoken decisions and owners',
        includes: 'Captured meeting transcripts and notes.',
        boundary:
          'Use an authorized transcript or a consent-gated meeting bot. A transcript can misattribute a speaker or miss a correction.',
      },
      {
        provider: 'Email',
        role: 'Written commitments',
        includes: 'Email deliberately forwarded, CCed or BCCed to the team address.',
        boundary:
          'The Timeline does not automatically read your whole inbox. Connecting Claude Code does not import email by itself.',
      },
    ],
    diagram: {
      label: 'Illustrative example · fictional team',
      query: 'Who owns SSO validation, and what did we decide last week?',
      sources: [
        {
          provider: 'Slack',
          stamp: 'Monday',
          signal: 'Priya owns the next SSO validation run.',
        },
        {
          provider: 'Meetings',
          stamp: 'Tuesday',
          signal: 'Limited rollout remains accepted.',
        },
        {
          provider: 'Email',
          stamp: 'Wednesday',
          signal: 'Customer repeats the SSO requirement.',
        },
      ],
      chronology: [
        'Priya owns the next SSO validation run.',
        'Limited rollout remains accepted.',
        'Customer repeats the SSO requirement.',
      ],
      answerTitle: 'The coding agent reads the work record, not MEMORY.md.',
      answerBody:
        'CLAUDE.md can still hold the test command. The owner and the decision come from captured Timeline evidence the member can see.',
      citations: ['01', '02', '03'],
    },
    interpretation: {
      title: 'Team memory is the work record both agents can cite.',
      body: [
        'If two coding agents need the same owner and decision, put that in The Timeline. If one developer wants Claude Code to stop repeating a formatting mistake, that belongs in auto memory or CLAUDE.md.',
      ],
    },
    limitations: [
      'Claude Code auto memory is per repository on that machine. It is not shared team memory.',
      'Installing the repository plugin is not publication in Anthropic’s public marketplace.',
      'Connecting an agent does not import Slack, email, or other sources by itself.',
      'timeline.remember stores cited evidence. It does not update decision objects, tasks, or other canonical records.',
    ],
    faqs: [
      {
        question: 'Does Claude Code already have shared memory?',
        answer:
          'Project CLAUDE.md in git is shared instructions. Auto memory is local to that Claude Code project. Neither one is a cited work record for teammates using Codex or ChatGPT.',
      },
      {
        question: 'Can I make Timeline read-only for an agent?',
        answer:
          'Yes. Uncheck capture during OAuth consent. The grant can still read what the member can see. timeline.remember then returns insufficient_scope.',
      },
      {
        question: 'Does the agent see private notes?',
        answer:
          'OAuth acts as the consenting member. Private and specifically shared items that member can already access may be returned. Static team keys see team-visible data only.',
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
      title: 'Give Claude Code the same record Codex will read.',
      body: 'Install the bundled plugin, complete OAuth for one team, and ask who owns the current work. Inspect the citations before you treat it as team memory.',
      label: 'Start free',
      href: '/sign-up',
    },
  },
] as const satisfies readonly EditorialGuide[];
