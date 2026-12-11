import type { EditorialGuide } from '@/components/marketing/editorial/guide-types';

export const WORKFLOW_GUIDES = [
  {
    slug: 'automate-daily-team-updates-in-slack',
    route: '/guides/automate-daily-team-updates-in-slack',
    title: 'Daily Slack updates for your async standup',
    seoTitle: 'Async standup in Slack: daily updates from captured work',
    shortTitle: 'Automate daily team updates',
    socialCard: {
      id: 'daily-slack-updates',
      label: 'Daily team updates',
      title: 'Automate daily team updates in Slack',
      alt: 'Guide preview showing how selected work becomes a daily Slack update with sources.',
      steps: ['Select the sources', 'Summarize changes', 'Send the update'],
      markers: ['IN', 'LOG', 'OUT'],
    },
    summary:
      'Catch up on internal progress, blockers and follow-ups from captured work. Configure daily delivery and add the plans or help requests the record cannot supply.',
    machineSummary:
      'Catch up on internal progress, blockers and follow-ups from captured work. Configure daily delivery and add the plans or help requests the record cannot supply.',
    nativeConnectors: ['Slack', 'GitHub'],
    topics: ['Automate daily team updates', 'cited work records'],
    answer: {
      title: 'An update you can act on',
      body: 'An async standup lets teammates share progress, plans and blockers without meeting at the same time. Start with a daily update from captured work, then ask people to add what it cannot know: their plans, judgement and requests for help.',
      checklist: [],
    },
    context: [
      'An async standup lets teammates share progress, plans and blockers without meeting at the same time. Start with a daily update from captured work, then ask people to add what it cannot know: their plans, judgement and requests for help.',
      'Use personal updates for your own briefing. Workspace admins manage the daily update sent to shared Slack channels or Telegram chats.',
    ],
    contextHeading: 'An update you can act on',
    workflowHeading: 'Try it with your team',
    workflowIntro: '',
    workflow: [
      {
        index: '01',
        title: 'Connect the work you want covered',
        body: 'Activate a Slack channel and add any other relevant sources. A workspace update can include more than that channel’s conversation.',
        output: '',
      },
      {
        index: '02',
        title: 'Choose the destination',
        body: 'Open Work → Updates for personal schedules and delivery. For a shared channel, an admin configures workspace daily-update delivery.',
        output: '',
        more: {
          href: '/help/updates',
          label: 'Configure update delivery',
        },
      },
      {
        index: '03',
        title: 'Read, then ask',
        body: 'Scan what changed and what needs attention. Ask about a blocker in the web app when you need its history.',
        output: '',
      },
    ],
    boundaries: [],
    diagram: {
      label: 'Sources to the answer',
      query: 'What changed in the Acme launch this morning?',
      sources: [
        {
          provider: 'GitHub',
          stamp: '09:10',
          signal: 'Importer PR merges.',
        },
        {
          provider: 'Email',
          stamp: '10:00',
          signal: 'Customer requests backfill validation.',
        },
        {
          provider: 'Slack',
          stamp: '10:30',
          signal: 'Priya will confirm the validation window.',
        },
      ],
      chronology: [
        'Importer PR merges.',
        'Customer requests backfill validation.',
        'Priya will confirm the validation window.',
      ],
      answerTitle: 'Code merged; validation is still outstanding.',
      answerBody:
        'The next step has an owner, but the record does not yet give a deadline or prove production delivery.',
      citations: ['01', '02', '03'],
    },
    limitations: [],
    faqs: [
      {
        question: 'Is a workspace update a Slack channel recap?',
        answer:
          'No. It summarizes the captured workspace activity available to that update. A channel recap stays within a conversation; choose the one that fits your question.',
      },
      {
        question: 'How do we use it for an async standup?',
        answer:
          'Read the daily update in your Slack channel, then reply with today’s plans, corrections and requests for help. Agree when people should respond and take a discussion live if it needs a decision. Timeline supplies the captured progress; it does not collect standup-form responses.',
      },
    ],
    relatedRoutes: [
      '/guides/summarize-slack-channels',
      '/guides/track-action-items-meetings-slack-email',
    ],
    screenshots: [
      {
        file: '33-digest-dark.png',
        alt: 'Daily workspace update with highlights, status, follow-ups, new tasks and upcoming calendar.',
        caption:
          'The scheduled update leads with highlights and follow-ups, then opens the linked work.',
      },
    ],
    cta: {
      title: 'Catch up on one project’s day.',
      body: 'Connect a relevant internal source, confirm activity has arrived, then review the daily update and open the sources behind a blocker.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'slack',
  },
  {
    slug: 'track-action-items-meetings-slack-email',
    route: '/guides/track-action-items-meetings-slack-email',
    title: 'Keep follow-ups current as the conversation changes',
    shortTitle: 'Track action items across conversations',
    socialCard: {
      id: 'meeting-action-items',
      label: 'Action items',
      title: 'Track action items across conversations',
      alt: 'Guide preview showing how to capture commitments, confirm owners, and track follow-up.',
      steps: ['Capture commitments', 'Confirm owners', 'Track follow-up'],
      markers: ['LOG', 'OWN', 'DO'],
    },
    summary:
      'Keep the internal commitment, owner and changing plan connected to the task, with sources behind proposed updates.',
    machineSummary:
      'Keep the internal commitment, owner and changing plan connected to the task, with sources behind proposed updates.',
    nativeConnectors: ['Slack'],
    topics: ['Track action items across conversations', 'cited work records'],
    answer: {
      title: 'The commitment changes after the meeting',
      body: 'Action items are easy to lose when the owner, date and latest status live in different conversations. The Timeline connects captured evidence with tasks and their history.',
      checklist: [],
    },
    context: [
      'Action items are easy to lose when the owner, date and latest status live in different conversations. The Timeline connects captured evidence with tasks and their history.',
    ],
    contextHeading: 'The commitment changes after the meeting',
    workflowHeading: 'Try it with your team',
    workflowIntro: '',
    workflow: [
      {
        index: '01',
        title: 'Capture the commitment',
        body: 'Connect a Granola folder or add the meeting transcript or note, then forward the follow-up email. Connect the channel where the team reports progress. Granola summaries remain labelled as generated or edited material; available transcripts are captured separately.',
        output: '',
      },
      {
        index: '02',
        title: 'Let the task follow the conversation',
        body: 'Eligible routine changes apply under your workspace policy and appear in history. Changes that need a decision wait in Approvals.',
        output: '',
      },
      {
        index: '03',
        title: 'Check what still needs doing',
        body: 'Open the task to see its current state and supporting history, or ask what is due and what is blocked.',
        output: '',
      },
    ],
    boundaries: [],
    diagram: {
      label: 'Sources to the answer',
      query: 'When is the pilot export due, and is it complete?',
      sources: [
        {
          provider: 'Meetings',
          stamp: 'Monday',
          signal: 'Mika agrees to send a pilot export Thursday.',
        },
        {
          provider: 'Email',
          stamp: 'Tuesday',
          signal: 'Customer accepts Friday instead.',
        },
        {
          provider: 'Slack',
          stamp: 'Thursday',
          signal: 'Mika says validation is still running.',
        },
      ],
      chronology: [
        'Mika agrees to send a pilot export Thursday.',
        'Customer accepts Friday instead.',
        'Mika says validation is still running.',
      ],
      answerTitle: 'Friday is agreed; completion is not recorded.',
      answerBody:
        'The email changes the commitment, while the Slack reply supports work in progress. Check the task history for an applied update or Approvals if it needs review.',
      citations: ['01', '02', '03'],
    },
    limitations: [],
    faqs: [
      {
        question: 'Does a new message always change the task?',
        answer:
          'No. Changes must satisfy the workspace’s approval policy. Ambiguous or consequential changes can wait for a person in Approvals.',
      },
      {
        question: 'Can I keep my existing task tool?',
        answer:
          'Yes. Supported imports can keep source-owned fields in sync. Keep editing those fields in the source tool and use Timeline for the surrounding context.',
      },
    ],
    relatedRoutes: [
      '/guides/software-project-handover-checklist-template',
      '/guides/weekly-engineering-updates-from-slack-linear-and-github',
    ],
    screenshots: [
      {
        file: '15-timeline-meeting-dark.png',
        alt: 'A captured meeting on the chronology with its transcript attached.',
        caption:
          'The meeting joins the same record as Slack and email, so the action still points at the original commitment.',
      },
    ],
    cta: {
      title: 'Recover the context behind one follow-up.',
      body: 'Capture the original commitment and later discussion, then ask what remains open and inspect the task’s source-linked history.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'slack',
  },
  {
    slug: 'software-project-handover-checklist-template',
    route: '/guides/software-project-handover-checklist-template',
    title: 'Hand over a project without losing the reasons',
    shortTitle: 'Prepare a software project handover',
    summary:
      'Give the next teammate or connected agent the internal decisions, current state, open work and sources needed to continue a project.',
    machineSummary:
      'Give the next teammate or connected agent the internal decisions, current state, open work and sources needed to continue a project.',
    nativeConnectors: ['Slack', 'GitHub'],
    topics: ['Prepare a software project handover', 'cited work records'],
    answer: {
      title: 'A handover is ready when someone can act',
      body: 'A useful handover explains what is live, what is unfinished and why the team chose the current path. Conversations and source records fill in the reasons a task list leaves out.',
      checklist: [],
    },
    context: [
      'A useful handover explains what is live, what is unfinished and why the team chose the current path. Conversations and source records fill in the reasons a task list leaves out.',
    ],
    contextHeading: 'A handover is ready when someone can act',
    workflowHeading: 'Try it with your team',
    workflowIntro: '',
    workflow: [
      {
        index: '01',
        title: 'Gather the current context',
        body: 'Connect the project sources or add the key notes and documents. Ask for the current state, decisions and open work.',
        output: '',
      },
      {
        index: '02',
        title: 'Walk through the handover',
        body: 'Use the checklist below with the incoming owner. Resolve missing context and name who will answer the remaining questions.',
        output: '',
      },
      {
        index: '03',
        title: 'Verify access and responsibility',
        body: 'The incoming owner should confirm access to the repository, deployment tools and customer contacts. Record the ownership change through the normal workspace workflow.',
        output: '',
      },
    ],
    boundaries: [],
    diagram: {
      label: 'Sources to the answer',
      query: 'What does Priya need to take over the Acme importer rollout?',
      sources: [
        {
          provider: 'GitHub',
          stamp: 'Wednesday',
          signal: 'Importer implementation merges.',
        },
        {
          provider: 'Slack',
          stamp: 'Thursday',
          signal: 'backfill validation keeps rollout on hold.',
        },
        {
          provider: 'Meetings',
          stamp: 'Friday',
          signal: 'Priya takes over validation planning.',
        },
      ],
      chronology: [
        'Importer implementation merges.',
        'backfill validation keeps rollout on hold.',
        'Priya takes over validation planning.',
      ],
      answerTitle: 'Ownership can transfer while rollout remains blocked.',
      answerBody:
        'Priya owns the next validation step; the receiving team still needs to verify operational access and agree timing.',
      citations: ['01', '02', '03'],
    },
    limitations: [
      'Timeline can summarize captured work. People must verify deployment state, access and customer acceptance.',
    ],
    faqs: [
      {
        question: 'Does a handover change ownership automatically?',
        answer:
          'No. A summary is context. Change ownership through the relevant task or project workflow and check any pending approvals.',
      },
      {
        question: 'Can I use this for a client handoff?',
        answer:
          'Yes. Include what was promised, what has been delivered, remaining acceptance criteria, and the next customer contact. Keep credentials in your approved access system.',
      },
    ],
    relatedRoutes: [
      '/guides/summarize-slack-channels',
      '/guides/weekly-engineering-updates-from-slack-linear-and-github',
    ],
    screenshots: [
      {
        file: '32-ask-handoff-dark.png',
        alt: 'Ask handoff brief with numbered citations and a source card.',
        caption:
          'Ask can draft a cited handoff from captured work. The receiving owner still verifies access and the next step.',
      },
    ],
    cta: {
      title: 'Hand over one piece of ongoing work.',
      body: 'Choose an internal project, capture its decision and progress, then ask what the next person or agent needs to know.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'slack',
    exampleTable: {
      heading: 'Project handover checklist',
      intro: 'Use these questions in the handover conversation.',
      caption: 'Example: an incoming owner takes over a customer portal pilot.',
      columns: ['Check', 'What the next owner needs'],
      rows: [
        ['Current state', 'Pilot is live for the test group; broader access is waiting.'],
        ['Decisions', 'Why the team chose a limited release and what would change that decision.'],
        ['Open work', 'Accessibility review, named owner and the next review date.'],
        ['Access', 'Confirmed repository, deployment and support access.'],
        ['Customer', 'Acceptance criteria and who will send the next update.'],
      ],
    },
  },
  {
    slug: 'summarize-slack-channels',
    route: '/guides/summarize-slack-channels',
    title: 'Summarize Slack channels and the work around them',
    seoTitle: 'Slack AI summaries, Slack recaps and cross-tool updates',
    shortTitle: 'Summarize Slack channels',
    summary:
      'Use Slack’s recap for a conversation, or retrieve captured cross-tool context when an internal decision also depends on documents, issues or code changes.',
    machineSummary:
      'Use Slack’s recap for a conversation, or retrieve captured cross-tool context when an internal decision also depends on documents, issues or code changes.',
    nativeConnectors: ['Slack', 'GitHub'],
    topics: ['Summarize Slack channels', 'cited work records'],
    answer: {
      title: 'Start with the question you need answered',
      body: 'Slack’s native summaries and recaps can help you catch up on supported conversations, depending on your plan and settings. They are a useful starting point when the answer is in Slack.',
      checklist: [],
    },
    context: [
      'Slack’s native summaries and recaps can help you catch up on supported conversations, depending on your plan and settings. They are a useful starting point when the answer is in Slack.',
      'The Timeline is useful when the conversation is only part of the story. A launch discussion, customer requirement and merged change can all inform the answer.',
    ],
    contextHeading: 'Start with the question you need answered',
    workflowHeading: 'Try it with your team',
    workflowIntro: '',
    workflow: [
      {
        index: '01',
        title: 'Capture the relevant channel',
        body: 'Choose the Slack channel in Connections. Bound conversation capture records subsequent messages; native workspace ingestion can read selected channel history, subject to Slack access and API limits.',
        output: '',
      },
      {
        index: '02',
        title: 'Add the other source when it matters',
        body: 'Connect the project’s issue tracker or repository, or forward the relevant customer email.',
        output: '',
      },
      {
        index: '03',
        title: 'Ask about the outcome',
        body: 'Ask “Is the launch confirmed for Friday?” rather than requesting a list of every message. Inspect the sources in the web app.',
        output: '',
      },
    ],
    boundaries: [],
    diagram: {
      label: 'Sources to the answer',
      query: 'Is the Acme launch confirmed for Friday?',
      sources: [
        {
          provider: 'Slack',
          stamp: 'Monday',
          signal: 'Friday rollout is proposed.',
        },
        {
          provider: 'Email',
          stamp: 'Tuesday',
          signal: 'Customer requires backfill validation first.',
        },
        {
          provider: 'GitHub',
          stamp: 'Wednesday',
          signal: 'Importer PR merges.',
        },
      ],
      chronology: [
        'Friday rollout is proposed.',
        'Customer requires backfill validation first.',
        'Importer PR merges.',
      ],
      answerTitle: 'A proposed date is not a confirmed release.',
      answerBody:
        'The channel plan has a customer dependency. The merge adds implementation evidence but does not establish deployment or approval.',
      citations: ['01', '02', '03'],
    },
    limitations: [],
    faqs: [
      {
        question: 'Should I start with Slack’s own summary?',
        answer:
          'If you need a recap of a supported Slack conversation, yes. Check your Slack plan and available features. Use Timeline when the question spans captured sources or needs the connected work history.',
      },
      {
        question: 'Can I receive a regular update?',
        answer:
          'Yes. Configure personal updates or admin-managed shared delivery. The daily-update guide explains the difference.',
      },
    ],
    relatedRoutes: [
      '/guides/automate-daily-team-updates-in-slack',
      '/guides/weekly-engineering-updates-from-slack-linear-and-github',
    ],
    screenshots: [
      {
        file: '12-timeline-slack-dark.png',
        alt: 'Timeline filtered to Slack captures from selected channels.',
        caption:
          'Selected Slack conversation lands on the chronology. Ask cites the thread instead of replacing Slack’s own recap.',
      },
    ],
    cta: {
      title: 'Ask why the internal plan changed.',
      body: 'Capture the relevant channel and any supporting project source. Ask about a decision you can verify and open the citations behind it.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'slack',
  },
  {
    slug: 'telegram-summary-bot-for-work-groups',
    route: '/guides/telegram-summary-bot-for-work-groups',
    title: 'Turn a Telegram work group into shared context',
    shortTitle: 'Telegram work-group capture',
    summary:
      'Capture group messages and voice notes, ask what changed, and receive a daily workspace update in Telegram.',
    machineSummary:
      'Capture group messages and voice notes, ask what changed, and receive a daily workspace update in Telegram.',
    nativeConnectors: ['Telegram'],
    topics: ['telegram summary bot', 'telegram ai summary', 'telegram chat summary bot'],
    answer: {
      title: 'From a voice note to a clear next step',
      body: 'A client leaves a voice note. Someone changes the delivery date. The Timeline keeps those captured messages together so the team can ask what was agreed.',
      checklist: [],
    },
    context: [
      'A client leaves a voice note. Someone changes the delivery date. The Timeline keeps those captured messages together so the team can ask what was agreed.',
      'The scheduled update covers the workspace, including other connected sources. For a question about this group, use /ask in the linked group.',
    ],
    contextHeading: 'From a voice note to a clear next step',
    workflowHeading: 'Try it with your team',
    workflowIntro: '',
    workflow: [
      {
        index: '01',
        title: 'Link the group',
        body: 'Create a Telegram source in Connections, add the bot to your group, and follow the /link instructions. Capture starts after the bot joins and the group is linked.',
        output: '',
        more: {
          href: '/help/telegram',
          label: 'Telegram setup and troubleshooting',
        },
      },
      {
        index: '02',
        title: 'Send a message or voice note',
        body: 'Send a new message and check that it appears in Timeline. Older group history is not imported.',
        output: '',
      },
      {
        index: '03',
        title: 'Ask about the work',
        body: 'Use /ask in the bound group. Group answers can use team-visible workspace history; open the web app to inspect rich source citations.',
        output: '',
      },
      {
        index: '04',
        title: 'Set up the daily update',
        body: 'An admin can configure delivery of the workspace daily update to a linked chat. There is no /summary command.',
        output: '',
      },
    ],
    boundaries: [],
    diagram: {
      label: 'Sources to the answer',
      query: 'What did the launch group decide about Friday?',
      sources: [
        {
          provider: 'Telegram',
          stamp: 'Monday',
          signal: 'Friday customer update is promised.',
        },
        {
          provider: 'Telegram',
          stamp: 'Tuesday',
          signal: 'Voice note: backfill is still the blocker.',
        },
        {
          provider: 'Telegram',
          stamp: 'Wednesday',
          signal: 'Hold the send until validation is confirmed.',
        },
      ],
      chronology: [
        'Friday customer update is promised.',
        'Voice note: backfill is still the blocker.',
        'Hold the send until validation is confirmed.',
      ],
      answerTitle: 'A promised update still has a blocker.',
      answerBody:
        'The group committed to Friday, then recorded backfill as a dependency. The later message qualifies the earlier promise.',
      citations: ['01', '02', '03'],
    },
    limitations: [],
    faqs: [
      {
        question: 'Can I connect a Telegram channel?',
        answer:
          'No. Capture supports linked groups and supergroups. Telegram channels cannot be bound.',
      },
      {
        question: 'Who can ask in the group?',
        answer:
          'Anyone in the bound group can use /ask, even without linking a Timeline account. An unlinked sender asks through the team agent against team-visible history, which can include other sources. Link your own account for direct-chat access to workspace context you can see.',
      },
    ],
    relatedRoutes: [
      '/guides/telegram-vs-slack-for-work',
      '/guides/automate-daily-team-updates-in-slack',
    ],
    screenshots: [
      {
        file: '17-timeline-voice-dark.png',
        alt: 'A Telegram voice memo on the timeline with its transcript and original audio.',
        caption:
          'A Telegram voice memo joins the work record with its transcript and the original audio, linked to its source.',
      },
    ],
    illustration: {
      kind: 'telegram-group',
      title: 'Acme launch group',
      caption:
        'The Timeline bot answers /ask in the bound group from captured messages and voice notes.',
      messages: [
        {
          from: 'Avery',
          role: 'member',
          text: '/ask what did we decide about Friday?',
        },
        {
          from: 'The Timeline',
          role: 'bot',
          text: 'Hold the send until backfill validation. Avery recorded that in Tuesday’s voice note. Open the web app for the source.',
        },
      ],
    },
    cta: {
      title: 'Start with one piece of work.',
      body: 'Connect a source or add a note, then ask about a real project.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'telegram',
  },
  {
    slug: 'telegram-vs-slack-for-work',
    route: '/guides/telegram-vs-slack-for-work',
    title: 'Telegram vs Slack for work: which fits your team?',
    shortTitle: 'Telegram vs Slack for work',
    dates: { modified: '2026-11-30', reviewed: '2026-11-30' },
    summary:
      'Telegram fits mobile conversations with customers and distributed groups. Slack fits organized internal work with channels, threads and workplace integrations.',
    machineSummary:
      'Telegram fits mobile conversations with customers and distributed groups. Slack fits organized internal work with channels, threads and workplace integrations.',
    nativeConnectors: ['Telegram', 'Slack'],
    topics: ['telegram vs slack', 'telegram for work', 'telegram work group'],
    answer: {
      title: 'Choose for the people and work involved',
      body: 'Choose Telegram when participants already use it and quick mobile messages, voice notes and group conversations matter most. Choose Slack when the team needs a dedicated workspace organized around projects and recurring internal collaboration.',
      checklist: [],
    },
    context: [
      'Choose Telegram when participants already use it and quick mobile messages, voice notes and group conversations matter most. Choose Slack when the team needs a dedicated workspace organized around projects and recurring internal collaboration.',
      'If you already use both, the handoff is the problem: a customer changes a requirement in Telegram while the team plans delivery in Slack. Capture the selected conversations so an answer can account for both.',
    ],
    contextHeading: 'Choose for the people and work involved',
    exampleTable: {
      heading: 'The practical tradeoffs',
      intro:
        'Check the current plan limits and administration options before committing your team.',
      caption: 'Telegram and Slack for work',
      columns: ['Need', 'Telegram', 'Slack'],
      rows: [
        [
          'Participation',
          'Easy for customers and partners who already use Telegram',
          'A dedicated workspace; guests or shared channels require setup',
        ],
        [
          'Organization',
          'Groups and topics suit lightweight coordination',
          'Channels and threads help separate projects and teams',
        ],
        [
          'Mobile work',
          'Voice notes and quick group messages suit field conversations',
          'Mobile access to the same internal workspace and tools',
        ],
        [
          'Administration and history',
          'Check group permissions and bot access; ordinary group chats are not end-to-end encrypted',
          'Check your plan’s history retention, identity controls and app permissions',
        ],
      ],
    },
    workflowHeading: 'If your team already uses both',
    workflowIntro: '',
    workflow: [
      {
        index: '01',
        title: 'Connect the conversations for one project',
        body: 'Link the customer’s Telegram group and activate the relevant Slack channel. Let participants know what is being captured.',
        output: '',
      },
      {
        index: '02',
        title: 'Ask about the commitment',
        body: 'In the web app, ask what you can tell the customer about the delivery date. The answer can bring together the customer request and internal follow-up.',
        output: '',
      },
      {
        index: '03',
        title: 'Follow up where the work happens',
        body: 'Use the answer to prepare your reply. Continue the conversation in its original tool; new captured activity keeps the shared record useful.',
        output: '',
      },
    ],
    boundaries: [],
    diagram: {
      label: 'Sources to the answer',
      query: 'Is the Friday customer update still on?',
      sources: [
        {
          provider: 'Telegram',
          stamp: '08:40',
          signal: 'Friday update promised to the customer.',
        },
        {
          provider: 'Telegram',
          stamp: '09:15',
          signal: 'Voice note: backfill is still blocking.',
        },
        {
          provider: 'Slack',
          stamp: '10:30',
          signal: 'Launch thread holds the rollout pending validation.',
        },
      ],
      chronology: [
        'Friday update promised to the customer.',
        'Voice note: backfill is still blocking.',
        'Launch thread holds the rollout pending validation.',
      ],
      answerTitle: 'The promise and the hold are both on the record.',
      answerBody:
        'Telegram captured the customer commitment and the voice-note blocker. Slack recorded the same hold in the launch thread. Neither source proves the update was sent.',
      citations: ['01', '02', '03'],
    },
    limitations: [],
    faqs: [
      {
        question: 'Does this move messages between Slack and Telegram?',
        answer:
          'No. The Timeline captures supported activity into a shared work record. It is not a chat bridge.',
      },
      {
        question: 'Can a Telegram group answer include other workspace sources?',
        answer:
          'An unlinked sender can ask against team-visible workspace history, including captured Slack sources. Choose a bound group whose members should receive that context. Private and restricted records remain subject to access rules.',
      },
    ],
    relatedRoutes: [
      '/guides/telegram-summary-bot-for-work-groups',
      '/guides/summarize-slack-channels',
    ],
    screenshots: [
      {
        file: '12-timeline-slack-dark.png',
        alt: 'Timeline filtered to Slack captures from selected channels.',
        caption:
          'Selected Slack conversation lands on the chronology. Bound Telegram groups join the same record.',
      },
    ],
    cta: {
      title: 'Start with one piece of work.',
      body: 'Connect a source or add a note, then ask about a real project.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'telegram',
  },
] as const satisfies readonly EditorialGuide[];
