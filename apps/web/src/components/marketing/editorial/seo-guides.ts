import type { EditorialGuide } from '@/components/marketing/editorial/content';

export const SEO_GUIDES = [
  {
    slug: 'decision-log-template',
    route: '/guides/decision-log-template',
    title: 'Decision log template: what a decision log is, with examples',
    shortTitle: 'Decision log template',
    summary:
      'A decision log records what was chosen, by whom, and why, with a link to the source. Copy the template, then keep it by hand or capture decisions in The Timeline.',
    machineSummary:
      'A decision log template with owner, options, reason, source link and status, plus two fictional examples and how Timeline stores a decision object linked to the original message.',
    nativeConnectors: ['Slack'],
    topics: [
      'decision log template',
      'decision log',
      'decision log example',
      'what is a decision log',
    ],
    answer: {
      title: 'Write down the choice, the reason, and where it was said.',
      body: 'A decision log is a dated list of choices a team intends to keep. Each row names the decision, the owner, the options considered, the reason, a source link, and whether it is still open, accepted, or rejected.',
      checklist: [
        'Record the decision in one sentence.',
        'Name the owner and the date.',
        'List options that were actually considered.',
        'Link the message, email or call that supports it.',
      ],
    },
    context: [
      'Decisions get lost in Slack threads, Telegram groups and calls. The next person inherits the outcome without the reason, then reopens the same debate.',
      'A spreadsheet or markdown table is enough if someone maintains it. Timeline can store the same kind of record as a decision object, with a link back to the captured message.',
    ],
    workflow: [
      {
        index: '01',
        title: 'Copy the template',
        body: 'Use the columns below. Keep status as draft, proposed, accepted or rejected. Leave a field blank rather than guessing.',
        output: 'An empty log you can paste into a document.',
      },
      {
        index: '02',
        title: 'Log a product call',
        body: 'After a call or Slack thread, write the choice in one sentence, name the owner, and paste a link to the thread or transcript. Mark options that were rejected.',
        output: 'One filled product decision.',
      },
      {
        index: '03',
        title: 'Log a vendor choice',
        body: 'Vendor debates often span email, a review call and chat. Put the chosen vendor, the rejected option and the reason on one row, then link the source that settled it.',
        output: 'One filled vendor decision.',
      },
      {
        index: '04',
        title: 'Find the source later',
        body: 'If the log lives in a document, the source link is the only way back. In Timeline, open the decision object. Facts and cited timeline activity keep a View link to the original event.',
        output: 'A decision that still points at its evidence.',
      },
      {
        index: '05',
        title: 'Keep it by hand or capture it',
        body: 'A hand-maintained log works when the team actually updates it. Timeline records a decision as its own object type, with statuses draft, proposed, accepted and rejected. Captured Slack, Telegram, email and calls can attach as cited activity. Eligible changes follow workspace policy; the rest stay in Approvals.',
        output: 'A maintained log, or a decision object with sources.',
      },
      {
        index: '06',
        title: 'Do not confuse it with an ADR',
        body: 'A decision log is the running list of product and delivery choices. A decision register is the same idea under a governance name. An architecture decision record (ADR) is a longer write-up of a software design choice, with context and consequences. Link out for ADRs instead of stretching this table.',
        output: 'The right artefact for the kind of choice.',
      },
    ],
    boundaries: [
      {
        provider: 'Slack',
        role: 'Where many choices are spoken',
        includes: 'Messages and threads captured from selected channels.',
        boundary:
          'Connect and activate only sources you can share. After capture, Timeline visibility governs access; it does not mirror every reader’s Slack membership.',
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
    ],
    prompt:
      'For [project] from [start] to [end], list captured decisions. For each, return the choice, date, owner, options mentioned, reason, source citation and whether it is proposed, accepted or rejected. Say when the source is missing.',
    toolkit: {
      title: 'Decision log template and examples',
      introduction:
        'Copy the markdown table into a document. The two filled rows are fictional; replace them with your own source links.',
      template:
        '| Decision | Date | Owner | Options considered | Reason | Source link | Status |\n| --- | --- | --- | --- | --- | --- | --- |\n| [one-sentence choice] | [date] | [name] | [options actually discussed] | [why this one] | [message, email or transcript] | [draft / proposed / accepted / rejected] |',
      example:
        'Illustrative product call: Acme rollout, 12 November 2026\nDecision: Keep the rollout limited until SSO validation finishes.\nOwner: Priya. Options: broad Friday launch; limited pilot; delay the release.\nReason: The customer required SSO before a wider launch [Slack #acme-rollout].\nStatus: Accepted.\n\nIllustrative vendor choice: Acme invoicing, 14 November 2026\nDecision: Use Harbor Payments for the invoice flow, not an in-house build.\nOwner: Maya. Options: Harbor Payments; build invoicing in-house; delay billing.\nReason: Harbor had already passed security review; an in-house build would slip the pilot [vendor review call].\nStatus: Accepted.',
      links: [
        {
          label: 'Architecture Decision Records',
          href: 'https://adr.github.io/',
        },
        {
          label: 'Object records, including decisions',
          href: '/help/objects',
        },
        {
          label: 'Review proposed changes',
          href: '/help/work',
        },
      ],
    },
    diagram: {
      label: 'Illustrative example · fictional team',
      query: 'Why is the Acme rollout still limited?',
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
      title: 'A log is useful when the next person can find the reason.',
      body: [
        'If a row has no owner or no source, it is a rumour. Keep rejected options visible so the debate does not restart from scratch.',
      ],
    },
    limitations: [
      'Uncaptured Slack threads, Telegram groups and calls never appear in Timeline.',
      'A decision object is not a project-governance register and not an ADR.',
      'Timeline statuses are draft, proposed, accepted and rejected. They do not invent extra columns for you.',
      'A cited answer can list decisions; it does not approve a proposed change by itself.',
    ],
    faqs: [
      {
        question: 'What is a decision log?',
        answer:
          'A dated list of choices, each with an owner, the options considered, the reason, a source link and a status. It is the memory of what was settled, not a task list.',
      },
      {
        question: 'Is a decision register the same thing?',
        answer:
          'Usually yes: a more formal name for the same running list. Use the register format your organisation already requires. This template covers the fields most logs need.',
      },
      {
        question: 'When should I write an ADR instead?',
        answer:
          'When the choice is a software architecture decision that needs context, consequences and a longer life than a chat thread. See adr.github.io. Keep product and vendor choices in the log.',
      },
    ],
    relatedRoutes: [
      '/guides/track-action-items-meetings-slack-email',
      '/guides/summarize-slack-channels',
    ],
    cta: {
      title: 'Try this with one project.',
      body: 'Start with sources you can share and a question you can verify. Inspect the supporting evidence before distributing the result.',
      label: 'Start free',
      href: '/sign-up',
    },
  },
  {
    slug: 'what-is-a-company-brain',
    route: '/guides/what-is-a-company-brain',
    title: 'What is a company brain, and how to build one',
    shortTitle: 'What is a company brain',
    summary:
      'A company brain is shared context people and AI agents can trust: who owns what, what was decided, and what changed, with sources. It can be a wiki, enterprise search, or a work record that updates itself.',
    machineSummary:
      'Defines a company brain, compares a documentation wiki, enterprise search and a self-updating work record, and explains where The Timeline fits without calling it a wiki or a search tool.',
    nativeConnectors: ['Slack'],
    topics: [
      'company brain',
      'company brain ai',
      'what is a company brain',
      'how to build a company brain',
    ],
    answer: {
      title: 'Shared context with owners, decisions and sources.',
      body: 'A company brain is the context a team and its agents use to answer who owns what, what was decided, and what changed. It only helps if those answers point at evidence the reader is allowed to see.',
      checklist: [
        'Name the sources you will include.',
        'Set who can see each source after capture.',
        'Decide who reviews suggested changes.',
        'Keep owners, decisions and recent changes retrievable with citations.',
      ],
    },
    context: [
      'People looking for a company brain, or company brain AI, usually want one place agents can read. The product shape still matters. A wiki, enterprise search and a work record solve different jobs.',
      'Build from sources you can share. Visibility and review are part of the design, not a later add-on.',
    ],
    workflow: [
      {
        index: '01',
        title: 'Pick the shape you actually need',
        body: 'A documentation wiki holds pages people edit on purpose: procedures, specs, runbooks. Enterprise search finds files and messages across many apps, with permission-aware retrieval. A work record updates itself from selected conversations and tools, then answers with citations. The Timeline is that third shape. It is not a wiki and not a search layer across hundreds of apps.',
        output: 'A chosen shape, not a blend of all three.',
      },
      {
        index: '02',
        title: 'Give agents the facts they cannot invent',
        body: 'Agents need owners, decisions and recent changes, each with a source. A wiki page can state a policy. Search can find a file. A work record can show when the policy changed and which message settled it.',
        output: 'A short list of questions the brain must answer.',
      },
      {
        index: '03',
        title: 'Pick sources',
        body: 'Start with the channels, inboxes and tools where the work already happens. Activate only what the intended readers may see. Connection alone does not import every past file or thread.',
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
        body: 'Eligible routine updates can apply under workspace policy and appear in history. Changes that need a decision go to Approvals. Agents may add cited notes; they do not silently rewrite the canonical record.',
        output: 'A review path the team can explain.',
      },
      {
        index: '06',
        title: 'Put The Timeline in the right slot',
        body: 'Use Timeline when you want a cited work record from selected Slack, Telegram, email, calls and native tools. Use a wiki when people should maintain durable pages. Use enterprise search when the job is finding material across a large app catalog. The compare pages versus Glean and Suda spell out those differences with citations.',
        output: 'A fair choice among the three shapes.',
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
          'Timeline does not automatically read your whole inbox. Check recipients and source visibility before forwarding.',
      },
    ],
    prompt:
      'For [project], using captured evidence I can see, answer who owns the current work, what was decided, and what changed from [start] to [end]. Cite sources. Label pending proposals separately from the accepted record.',
    toolkit: {
      title: 'Build checklist',
      introduction:
        'Use this when you are choosing how to build a company brain. The filled example is fictional.',
      template:
        'Job: [owners / decisions / recent changes / find a file / edit a durable page]\nShape: [wiki / enterprise search / work record]\nSources in scope: [channels, inboxes, tools]\nVisibility: [who may read captured evidence]\nReview: [what applies automatically / what needs Approvals]\nAgent access: [OAuth as a member / read-only / notes via remember]\nOut of scope: [what this brain will not claim]',
      example:
        'Illustrative Acme company brain\nJob: owners, decisions and what changed this week, with sources.\nShape: work record, not a wiki and not enterprise search.\nSources: selected Slack channel, forwarded customer email, launch review call.\nVisibility: team-visible captures; private notes stay private.\nReview: routine field updates under policy; launch-scope changes in Approvals.\nOut of scope: searching every Drive file; editing a handbook in Timeline.',
      links: [
        {
          label: 'The Timeline vs Glean',
          href: '/compare/the-timeline-vs-glean',
        },
        {
          label: 'The Timeline vs Suda',
          href: '/compare/the-timeline-vs-suda',
        },
        {
          label: 'How Timeline works',
          href: '/how-it-works',
        },
      ],
    },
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
        'If people need to edit a durable page, use a wiki. If they need to find a file across many apps, use enterprise search. If they need what changed and who decided, with the message behind it, use a work record.',
      ],
    },
    limitations: [
      'The Timeline does not replace a documentation wiki or an enterprise search product.',
      'Capture is limited to sources you activate and evidence the reader can see.',
      'Suda and Glean publish different products; read the cited compare pages before treating them as interchangeable.',
      'An agent with a Timeline connection does not automatically import Slack, email or other tools.',
    ],
    faqs: [
      {
        question: 'What is a company brain?',
        answer:
          'Shared context people and AI agents can query for owners, decisions and recent changes, with sources. The implementation may be a wiki, enterprise search, a work record, or some mix you assemble yourself.',
      },
      {
        question: 'Is The Timeline a company brain AI?',
        answer:
          'It is a shared work record that people and agents can ask, with citations. That is one way to build a company brain. It is not a wiki and not enterprise search across hundreds of apps.',
      },
      {
        question: 'How do I build a company brain?',
        answer:
          'Pick the shape, pick sources, set visibility, and decide who reviews changes. Then connect agents so they read the same record under the same access rules.',
      },
    ],
    relatedRoutes: [
      '/guides/search-slack-and-google-drive-together',
      '/guides/decision-log-template',
    ],
    cta: {
      title: 'Try this with one project.',
      body: 'Start with sources you can share and a question you can verify. Inspect the supporting evidence before distributing the result.',
      label: 'Start free',
      href: '/sign-up',
    },
  },
  {
    slug: 'shared-team-memory-for-claude-code',
    route: '/guides/shared-team-memory-for-claude-code',
    title: 'Shared team memory for Claude Code',
    shortTitle: 'Claude Code team memory',
    summary:
      'Claude Code remembers project instructions in CLAUDE.md and local auto memory. Shared team memory for decisions, owners and recent changes lives in The Timeline, which Claude Code and Codex can both read.',
    machineSummary:
      'Explains Claude Code CLAUDE.md and auto memory, their limits across teammates and tools, and how the bundled Timeline plugin uses OAuth so Claude Code and Codex share the same cited work record.',
    nativeConnectors: ['Slack'],
    topics: ['claude code shared memory', 'claude code team memory'],
    answer: {
      title: 'Share work context, not the codebase’s memory files.',
      body: 'Claude Code loads CLAUDE.md (and AGENTS.md when present) plus auto memory notes it writes for that repository. Teammates and other tools do not see auto memory. For decisions, owners and recent changes, connect Claude Code and Codex to the same Timeline workspace.',
      checklist: [
        'Keep coding standards in CLAUDE.md.',
        'Treat auto memory as local to that Claude Code project.',
        'Put owners, decisions and recent changes in Timeline.',
        'Connect Claude Code and Codex with the bundled plugin and OAuth.',
      ],
    },
    context: [
      'Claude Code shared memory usually means “can the next teammate’s agent see what mine learned?” CLAUDE.md in git can share instructions. Auto memory cannot. Neither is a work record of Slack, email or calls.',
      'The Timeline is team work context: captured activity with citations. It is not Claude Code’s code memory and not a dump of the repository.',
    ],
    workflow: [
      {
        index: '01',
        title: 'See what Claude Code remembers today',
        body: 'Each session starts with a fresh context window. CLAUDE.md files are instructions you write: user-level, project-level in git, or local. Claude can read AGENTS.md in place of CLAUDE.md. Auto memory is notes Claude writes for itself (preferences, corrections, some project context it cannot derive from the code), stored per repository under ~/.claude/projects, shared across worktrees of that repo, loaded from MEMORY.md up to the first 200 lines or 25KB. Anthropic’s current memory docs own those details.',
        output: 'A clear split between instructions, local auto memory and team work context.',
      },
      {
        index: '02',
        title: 'Name the limits across teammates and tools',
        body: 'A teammate cloning the repo gets CLAUDE.md. They do not get your auto memory directory. Codex, Cursor and ChatGPT do not read Claude Code’s MEMORY.md. A Slack decision is absent unless someone pasted it into CLAUDE.md, which is the wrong place for a living work record.',
        output: 'A list of what stays local to one agent.',
      },
      {
        index: '03',
        title: 'Share decisions, owners and recent changes',
        body: 'The shared layer is who owns the work, what was decided, and what changed, with sources. That is not code, not coding standards, and not Claude’s personal preferences. Keep those in CLAUDE.md or auto memory.',
        output: 'A short contract for team memory.',
      },
      {
        index: '04',
        title: 'Connect Claude Code and Codex to Timeline',
        body: 'Install the bundled Timeline plugin from this repository. For Claude Code: claude plugin marketplace add timborovkov/the-timeline-ai then claude plugin install timeline@timeline. Restart, start a new conversation, and complete browser OAuth: sign in, choose the team, review scopes. Codex uses the matching marketplace plugin and the same hosted MCP URL. Both packages add the Timeline skill and Streamable HTTP connection. Repository install is not an Anthropic or OpenAI marketplace listing.',
        output: 'Two coding agents authorized on the same workspace.',
      },
      {
        index: '05',
        title: 'Read context and add notes',
        body: 'Use timeline.search, timeline.get and timeline.subject to read visible evidence. Use timeline.remember to store a cited note; it does not change canonical records. Capture is a separate consent checkbox, on by default. Uncheck it for a read-only grant. timeline.ask is a separate owner/admin agent:ask scope for paid, proposal-only Timeline agent turns.',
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
          'Timeline does not automatically read your whole inbox. Connecting Claude Code does not import email by itself.',
      },
    ],
    prompt:
      'Using Timeline evidence I can see, what was decided for [project], who owns the next step, and what changed since [date]? Cite sources. Do not use CLAUDE.md or auto memory as proof of a team decision.',
    toolkit: {
      title: 'Connect and operate',
      introduction:
        'Install commands match the repository plugin README. The worked example is fictional work context, not code memory.',
      template:
        'Claude Code install:\nclaude plugin marketplace add timborovkov/the-timeline-ai\nclaude plugin install timeline@timeline\nThen restart, start a new conversation, sign in, choose a team, review scopes.\nCapture checkbox: on for timeline.remember; off for read-only.\nRead: timeline.search / timeline.get / timeline.subject\nNote: timeline.remember (cited evidence only)\nDo not store: code, secrets, CLAUDE.md contents as if they were Timeline facts.',
      example:
        'Illustrative Acme session\nQuestion: Who owns SSO validation, and is the limited rollout still accepted?\nTimeline: Priya owns the next validation run [Slack]. Limited rollout remains accepted [launch review].\nRemember: only if you were asked to leave a cited progress note. Unchecked capture would refuse remember.',
      links: [
        {
          label: 'Install in Claude Code',
          href: 'https://github.com/timborovkov/the-timeline-ai/tree/main/plugins/timeline/skills#install-in-claude-code',
        },
        {
          label: 'Claude Code memory docs',
          href: 'https://code.claude.com/docs/en/memory',
        },
        {
          label: 'Agent setup',
          href: '/help/agents',
        },
        {
          label: 'Hosted MCP and OAuth',
          href: '/agents/setup.md',
        },
      ],
    },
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
        'If two coding agents need the same owner and decision, put that in Timeline. If one developer wants Claude Code to stop repeating a formatting mistake, that belongs in auto memory or CLAUDE.md.',
      ],
    },
    limitations: [
      'Claude Code auto memory is per repository on that machine. It is not shared team memory.',
      'Installing the repository plugin is not publication in Anthropic’s public marketplace.',
      'Connecting an agent does not import Slack, email or other sources by itself.',
      'timeline.remember stores cited evidence. It does not update decision objects, tasks or other canonical records.',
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
    relatedRoutes: ['/guides/decision-log-template', '/guides/what-is-a-company-brain'],
    cta: {
      title: 'Try this with one project.',
      body: 'Start with sources you can share and a question you can verify. Inspect the supporting evidence before distributing the result.',
      label: 'Start free',
      href: '/sign-up',
    },
  },
] as const satisfies readonly EditorialGuide[];
