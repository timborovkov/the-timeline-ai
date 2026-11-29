import type { EditorialGuide } from '@/components/marketing/editorial/content';

export const WORKFLOW_GUIDES = [
  {
    slug: 'automate-daily-team-updates-in-slack',
    route: '/guides/automate-daily-team-updates-in-slack',
    title: 'How to automate daily team updates in Slack',
    shortTitle: 'Automate daily team updates',
    summary:
      'Set up daily team updates from captured work, choose a Slack channel, Slack DMs, a Telegram group, Telegram DMs or email, and check blockers without running an async standup by hand.',
    machineSummary:
      'Set up daily team updates from captured work, deliver them to a Slack channel, Slack DMs, a Telegram group, Telegram DMs or email, and check blockers and follow-ups without asking everyone to rewrite their day.',
    nativeConnectors: ['Slack', 'GitHub'],
    topics: ['Automate daily team updates', 'templates', 'cited work records'],
    answer: {
      title: 'Choose between collecting updates and summarizing recorded work.',
      body: 'A scheduled check-in asks teammates to report progress. A generated daily update summarizes evidence already captured from conversations and connected tools. Use a check-in when important work happens off-channel; use a generated update when the record is useful enough to summarize. Keep a way for people to correct either version.',
      checklist: [
        'Choose one audience and a reporting window.',
        'Confirm that useful source records have arrived.',
        'Confirm the shared delivery destination and team timezone.',
        'Check blockers and owners against citations before acting.',
      ],
    },
    context: [
      'A daily update should answer what changed, what needs attention, and who owns the next step. Message counts do not answer those questions.',
      'An async standup asks teammates to rewrite progress, blockers and next steps. Slack conversation summaries catch you up on one channel. Recaps are a daily sidebar digest of unread channels you choose. Timeline assembles a workspace update from captured work instead of collecting a new round of answers.',
    ],
    workflow: [
      {
        index: '01',
        title: 'Pick the right kind of update',
        body: 'For a conversation catch-up, use Slack conversation summaries on Pro and above: conversation menu, then Summarize channel or Summarize conversation. Recaps are a separate Business+ and Enterprise+ sidebar digest of unread channels you choose. For an async standup, collect answers to a consistent prompt. For an update spanning conversations and delivery records, use Timeline’s captured work. Do not treat these outputs as interchangeable.',
        output: 'An audience and a chosen method.',
      },
      {
        index: '02',
        title: 'Connect one active source',
        body: 'Link an authorized Slack channel or activate selected native Slack sources. Confirm a recent decision or blocker appears in Timeline before adding more tools. Capture authorized email or call context if that is where the team makes commitments.',
        output: 'A record that contains actual team work.',
      },
      {
        index: '03',
        title: 'Configure delivery',
        body: 'On Home, open Customize updates to preview a daily brief or weekly overview and choose where to receive it. A workspace admin can send the shared update to a Slack channel, Slack DMs for linked members, a Telegram group, Telegram DMs for linked members, or email. Confirm the team time zone.',
        output: 'A schedule and a delivery destination for the intended audience.',
      },
      {
        index: '04',
        title: 'Inspect the first daily update',
        body: 'Open Update history under Work → Updates after the scheduled run. Review highlights, follow-ups and linked work. Open a source you already know and check that the wording preserves its meaning. An empty section can mean missing capture, not an absence of work.',
        output: 'A checked first update.',
      },
      {
        index: '05',
        title: 'Ask for a focused brief when needed',
        body: 'Choose workspace activity or new matches from the saved views you follow. For a narrative brief about one project or a specific reporting period, use the template below in Ask.',
        output: 'A separate project brief for the requested window.',
      },
      {
        index: '06',
        title: 'Keep corrections visible',
        body: 'Ask owners to correct a missing or inaccurate item in the source conversation. Review any proposed task or record changes separately. A daily update can mention a proposal without applying it.',
        output: 'A repeatable review habit.',
      },
    ],
    boundaries: [
      {
        provider: 'Slack',
        role: 'Decisions and coordination',
        includes: 'Messages and threads captured from selected channels.',
        boundary:
          'Connect and activate only sources you can share. After capture, Timeline visibility governs access; it does not mirror every reader’s Slack membership.',
      },
      {
        provider: 'Email',
        role: 'Written commitments',
        includes: 'Email deliberately forwarded, CCed or BCCed to the team address.',
        boundary:
          'Timeline does not automatically read your whole inbox. Check recipients and source visibility before forwarding.',
      },
      {
        provider: 'GitHub',
        role: 'Implementation evidence',
        includes:
          'Captured pull requests, reviews, releases and workflow results from selected repositories.',
        boundary:
          'Default-branch commit polling is bounded. A merge or successful workflow does not by itself establish a production deployment.',
      },
    ],
    prompt:
      'For [project], summarize captured work from [start] to [end] in [timezone]. Return changes, decisions, blockers and next steps with owners and source citations. Label pending changes and missing evidence.',
    toolkit: {
      title: 'Template and worked example',
      introduction:
        'Copy this template into a document or message. The filled example is illustrative; replace its source labels with links to your own evidence.',
      template:
        'Team / project: [name]\nWindow and timezone: [start → end]\nChanges: [what changed + evidence]\nDecisions: [decision + who confirmed + source]\nBlockers: [impact + owner + source]\nNext steps: [action + owner + date, or unknown]\nMissing evidence / pending changes: [gaps]\nReviewed by: [name]',
      example:
        'Illustrative project brief — Acme launch, 12 November\nChanges: Callback PR merged; production release not verified [GitHub PR].\nDecisions: Keep the rollout limited [Slack launch thread].\nBlockers: Customer still needs SSO validation [forwarded email].\nNext step: Priya to confirm validation timing; due date not recorded [Slack reply].\nReview: Do not describe the rollout as shipped.',
      links: [
        {
          label: 'Daily update use case',
          href: '/use-cases/team-daily-log',
        },
        {
          label: 'Slack connection and capture limits',
          href: '/integrations/slack',
        },
        {
          label: 'Work and digests',
          href: '/help/work',
        },
        {
          label: 'Slack’s native summaries and recaps',
          href: 'https://slack.com/help/articles/25076892548883-Guide-to-AI-features-in-Slack',
        },
      ],
    },
    diagram: {
      label: 'Illustrative example · fictional team',
      query: 'What changed in the Acme launch this morning?',
      sources: [
        {
          provider: 'GitHub',
          stamp: '09:10',
          signal: 'Callback PR merges.',
        },
        {
          provider: 'Email',
          stamp: '10:00',
          signal: 'Customer requests SSO validation.',
        },
        {
          provider: 'Slack',
          stamp: '10:30',
          signal: 'Priya will confirm the validation window.',
        },
      ],
      chronology: [
        'Callback PR merges.',
        'Customer requests SSO validation.',
        'Priya will confirm the validation window.',
      ],
      answerTitle: 'Code merged; validation is still outstanding.',
      answerBody:
        'The next step has an owner, but the record does not yet give a deadline or prove production delivery.',
      citations: ['01', '02', '03'],
    },
    interpretation: {
      title: 'Measure usefulness by the questions the update resolves.',
      body: [
        'Ask whether a reader can find the blocker, its owner and the original statement. If the same clarification is needed every morning, improve capture or the question before adding more summary text.',
      ],
    },
    limitations: [
      'Unrecorded calls and private work outside the shared scope are absent.',
      'A scheduled run and delivery depend on working connections and destination permissions.',
      'The example is a suggested project brief, not a promise of the exact digest layout.',
      'Source access and the delivery audience must be appropriate before sharing.',
    ],
    faqs: [
      {
        question: 'Is an automated daily update the same as an async standup?',
        answer:
          'No. An async standup collects fresh answers from people. A generated update uses recorded activity. Slack conversation summaries and Recaps are catch-up in Slack, not a team update. Use human check-ins for work that has not been captured.',
      },
      {
        question: 'Can I customize the scheduled digest with this prompt?',
        answer:
          'Use the prompt in Ask for a one-off answer. To change your recurring briefing, use Customize updates on Home.',
      },
      {
        question: 'What if a teammate has no activity in the update?',
        answer:
          'Check source coverage and ask the person. Missing captured activity is not evidence that someone did no work.',
      },
    ],
    relatedRoutes: [
      '/guides/track-action-items-meetings-slack-email',
      '/guides/weekly-engineering-updates-from-slack-linear-and-github',
    ],
    cta: {
      title: 'Try this with one project.',
      body: 'Start with sources you can share and a question you can verify. Inspect the supporting evidence before distributing the result.',
      label: 'Start free',
      href: '/sign-up',
    },
  },
  {
    slug: 'track-action-items-meetings-slack-email',
    route: '/guides/track-action-items-meetings-slack-email',
    title: 'How to track action items across meetings, Slack, and email',
    shortTitle: 'Track action items across conversations',
    summary:
      'Use an owner, due date, status and source for every action item. Reconcile later corrections across calls, Slack and email before updating your task board.',
    machineSummary:
      'Use an owner, due date, status and source for every action item. Reconcile later corrections across calls, Slack and email before updating your task board.',
    nativeConnectors: ['Slack'],
    topics: ['Track action items across conversations', 'templates', 'cited work records'],
    answer: {
      title: 'Keep one action record with links to the original commitment.',
      body: 'Write each action as a verb and an observable result. Attach an owner, a due date when explicitly agreed, the latest supported status, and source links. A meeting suggestion becomes a commitment only when someone accepts it; a later message may revise the date without proving the work is complete.',
      checklist: [
        'Capture the exact action and its source.',
        'Separate assigned owners from suggested owners.',
        'Keep dates unknown when nobody agreed them.',
        'Require evidence or owner confirmation before closing the task.',
      ],
    },
    context: [
      'Meeting notes can name a task while email changes its deadline and Slack records completion. Tracking only the meeting creates stale work; treating every mention as a new task creates duplicates.',
      'A shared spreadsheet is enough for a small team. Use the same columns and review it regularly. Timeline helps retrieve the supporting conversations and review proposed task changes when the history is spread across tools.',
    ],
    workflow: [
      {
        index: '01',
        title: 'Capture the commitment',
        body: 'Use an authorized meeting transcript or notes, link the relevant Slack channel, and forward the needed email to your team address. Verify that each source has processed and is visible to the intended reviewers.',
        output: 'A searchable source for each commitment.',
      },
      {
        index: '02',
        title: 'Extract actions with clear acceptance criteria',
        body: 'Ask for the action, owner, date and supporting quote or citation. “Investigate export errors” needs a result such as an explanation and a next step. Keep “we should consider” suggestions separate from accepted assignments.',
        output: 'A draft action list with unknown fields marked.',
      },
      {
        index: '03',
        title: 'Reconcile later changes',
        body: 'Search the same project and people across the reporting window. Compare the original agreement with corrections, rescheduling and completion messages. Keep a change history rather than silently replacing the original due date.',
        output: 'One current interpretation per action.',
      },
      {
        index: '04',
        title: 'Review proposed task changes',
        body: 'In Timeline, inspect proposed task or record changes before accepting them. A cited answer is not itself a task write. With a spreadsheet, make the equivalent change manually after the owner confirms it.',
        output: 'A reviewed task record.',
      },
      {
        index: '05',
        title: 'Verify completion and hand back gaps',
        body: 'Link the delivered result or the owner’s confirmation. If a source says “sent” but the recipient says it is incomplete, preserve that conflict and ask for clarification. Do not close an item because discussion went quiet.',
        output: 'Closed work with evidence, or a named follow-up.',
      },
    ],
    boundaries: [
      {
        provider: 'Slack',
        role: 'Decisions and coordination',
        includes: 'Messages and threads captured from selected channels.',
        boundary:
          'Connect and activate only sources you can share. After capture, Timeline visibility governs access; it does not mirror every reader’s Slack membership.',
      },
      {
        provider: 'Email',
        role: 'Written commitments',
        includes: 'Email deliberately forwarded, CCed or BCCed to the team address.',
        boundary:
          'Timeline does not automatically read your whole inbox. Check recipients and source visibility before forwarding.',
      },
      {
        provider: 'Meetings',
        role: 'Discussion and assigned next steps',
        includes: 'Captured meeting transcripts and notes.',
        boundary:
          'Use an authorized transcript or a consent-gated meeting bot. A transcript can misattribute a speaker or miss a correction; verify important commitments.',
      },
    ],
    prompt:
      'For [project] from [start] to [end], find commitments across captured meetings, Slack and email. Return action, owner, agreed date, latest supported status and sources. Separate suggestions, accepted commitments, revisions and completion evidence.',
    toolkit: {
      title: 'Template and worked example',
      introduction:
        'Copy this template into a document or message. The filled example is illustrative; replace its source labels with links to your own evidence.',
      template:
        'Action: [verb + observable result]\nOwner: [confirmed person / unassigned]\nAgreed date: [date + timezone / not agreed]\nStatus: [proposed / accepted / in progress / blocked / complete]\nOriginal source: [link]\nLatest correction or completion: [link]\nReview needed: [question / none]',
      example:
        'Illustrative action — Send the pilot export\nOwner: Mika [meeting transcript].\nOriginal date: Thursday [meeting transcript].\nRevised date: Friday, accepted by the customer [forwarded email].\nStatus: In progress; Slack says the export is being validated [Slack reply].\nReview needed: Update the task date after reviewing the accepted correction. Do not mark complete.',
      links: [
        {
          label: 'Capture email and meeting context',
          href: '/help/capture',
        },
        {
          label: 'Review work and proposed changes',
          href: '/help/work',
        },
        {
          label: 'Task boards',
          href: '/use-cases/task-board',
        },
      ],
    },
    diagram: {
      label: 'Illustrative example · fictional team',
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
    interpretation: {
      title: 'Track the commitment, not the number of reminders.',
      body: [
        'An action item is useful when another person can tell what result is owed, who owns it and what evidence would close it. Keep a short history when that agreement changes.',
      ],
    },
    limitations: [
      'Only captured and visible sources can support the answer.',
      'A transcript may contain speaker or date errors.',
      '“Done” in chat can describe a partial result; check the acceptance criteria.',
      'Dates suggested by the model are not agreed deadlines.',
    ],
    faqs: [
      {
        question: 'Should every meeting action become a task?',
        answer:
          'No. Record decisions, ideas and commitments separately. Create or accept a task when there is actionable work and enough evidence of responsibility.',
      },
      {
        question: 'What if two people appear to own the action?',
        answer:
          'Keep the ownership conflict visible and ask them to confirm a single accountable owner. Do not infer responsibility from who sent the most messages.',
      },
      {
        question: 'Does extracting action items update an external task tracker?',
        answer:
          'A retrieved answer does not write to a task tracker. Eligible Timeline updates can apply under workspace policy.',
      },
    ],
    relatedRoutes: [
      '/guides/software-project-handover-checklist-template',
      '/guides/weekly-engineering-updates-from-slack-linear-and-github',
    ],
    cta: {
      title: 'Try this with one project.',
      body: 'Start with sources you can share and a question you can verify. Inspect the supporting evidence before distributing the result.',
      label: 'Start free',
      href: '/sign-up',
    },
  },
  {
    slug: 'software-project-handover-checklist-template',
    route: '/guides/software-project-handover-checklist-template',
    title: 'Project handover checklist and template for software teams',
    shortTitle: 'Prepare a software project handover',
    summary:
      'Hand over a software project with a copyable checklist covering delivery state, decisions, access, operational ownership, blockers and the next commitments.',
    machineSummary:
      'Hand over a software project with a copyable checklist covering delivery state, decisions, access, operational ownership, blockers and the next commitments.',
    nativeConnectors: ['Slack', 'GitHub'],
    topics: ['Prepare a software project handover', 'templates', 'cited work records'],
    answer: {
      title: 'A handover is complete when the receiving owner can continue the work.',
      body: 'Prepare a brief with current scope, release state, owners, open decisions, risks, access requirements and immediate next steps. Link the supporting records, then have the receiving owner verify access and explain the next action back to you. A document alone does not establish readiness.',
      checklist: [
        'Name the outgoing and receiving owners.',
        'Separate merged, released and customer-verified work.',
        'List access checks without including credentials.',
        'Agree the next action and a support window.',
      ],
    },
    context: [
      'A generic project handover often lists files but omits why a decision was made or which release is actually live. Software teams need both operational readiness and the reasoning behind unfinished work.',
      'You can fill the template manually from your tracker, runbook and conversations. Timeline can assemble a cited draft from captured sources, but access checks, production verification and acceptance still require people.',
    ],
    workflow: [
      {
        index: '01',
        title: 'Fix the handover boundary',
        body: 'Name the project, scope, cutoff date, outgoing owner and receiving owner. Specify whether this is an internal ownership transfer, client delivery or temporary cover. List what is explicitly outside the handover.',
        output: 'A clear transfer of responsibility.',
      },
      {
        index: '02',
        title: 'Reconstruct delivery state',
        body: 'Collect the current task state, merged changes, release evidence and remaining blockers. Ask Timeline for a cited chronology or inspect the sources directly. Confirm the deployed version through the team’s trusted release process.',
        output: 'A status statement that separates code and delivery.',
      },
      {
        index: '03',
        title: 'Explain decisions and unresolved questions',
        body: 'Record important choices, alternatives rejected, customer commitments and pending approvals. Include the decision source and an owner for every open question. Distinguish the accepted record from a proposed change.',
        output: 'Context the receiving owner can challenge.',
      },
      {
        index: '04',
        title: 'Check operational access',
        body: 'Have the receiving owner verify repository, tracker, monitoring and runbook access using the normal access process. Record whether each check passed, not passwords, tokens or private invitation links. Verify escalation and rollback ownership.',
        output: 'An access checklist with gaps assigned.',
      },
      {
        index: '05',
        title: 'Walk through the next action',
        body: 'Ask the receiving owner to describe the next delivery step and the response to a realistic incident. Resolve ambiguities, agree an acknowledgement and define how long the outgoing owner remains available.',
        output: 'An accepted handover with a support window.',
      },
    ],
    boundaries: [
      {
        provider: 'Slack',
        role: 'Decisions and coordination',
        includes: 'Messages and threads captured from selected channels.',
        boundary:
          'Connect and activate only sources you can share. After capture, Timeline visibility governs access; it does not mirror every reader’s Slack membership.',
      },
      {
        provider: 'GitHub',
        role: 'Implementation evidence',
        includes:
          'Captured pull requests, reviews, releases and workflow results from selected repositories.',
        boundary:
          'Default-branch commit polling is bounded. A merge or successful workflow does not by itself establish a production deployment.',
      },
      {
        provider: 'Meetings',
        role: 'Discussion and assigned next steps',
        includes: 'Captured meeting transcripts and notes.',
        boundary:
          'Use an authorized transcript or a consent-gated meeting bot. A transcript can misattribute a speaker or miss a correction; verify important commitments.',
      },
    ],
    prompt:
      'Draft a handover for [project] as of [cutoff]. Include current delivery state, decisions, owners, blockers, pending approvals and next steps from captured sources. Cite each claim and list access checks and production facts that still require human verification.',
    toolkit: {
      title: 'Template and worked example',
      introduction:
        'Copy this template into a document or message. The filled example is illustrative; replace its source labels with links to your own evidence.',
      template:
        'Project / cutoff: [name + date + timezone]\nOutgoing owner → receiving owner: [names]\nScope and exclusions: [what transfers]\nDelivery: [merged / released / verified + evidence]\nKey decisions: [decision + rationale + source]\nOpen work: [action + owner + due date + status]\nCustomer commitments: [agreement + source]\nAccess checks: [repo / tracker / monitoring / runbook: verified or pending]\nOperations: [deployment, rollback and escalation owners]\nRisks / pending approvals: [items]\nNext action: [owner + action + date]\nAcceptance and support window: [acknowledgement + end date]',
      example:
        'Illustrative handover — Acme callback, 14 November\nOutgoing owner: Maya. Receiving owner: Priya.\nDelivery: PR merged [GitHub]; broad rollout held for SSO validation [Slack].\nDecision: Keep the pilot limited until validation [review call].\nOpen work: Priya to arrange the next validation run; date not yet agreed.\nAccess: Repo confirmed by Priya; monitoring access still pending.\nAcceptance: Pending monitoring access and next-run confirmation.\nSupport window: To be agreed with Maya. No production-readiness claim yet.',
      links: [
        {
          label: 'Onboarding and repeat questions',
          href: '/use-cases/onboarding-and-repeat-questions',
        },
        {
          label: 'Document capture and visibility',
          href: '/help/documents',
        },
        {
          label: 'GitHub delivery evidence',
          href: '/integrations/github',
        },
      ],
    },
    diagram: {
      label: 'Illustrative example · fictional team',
      query: 'What does Priya need to take over the Acme callback rollout?',
      sources: [
        {
          provider: 'GitHub',
          stamp: 'Wednesday',
          signal: 'Callback implementation merges.',
        },
        {
          provider: 'Slack',
          stamp: 'Thursday',
          signal: 'SSO validation keeps rollout on hold.',
        },
        {
          provider: 'Meetings',
          stamp: 'Friday',
          signal: 'Priya takes over validation planning.',
        },
      ],
      chronology: [
        'Callback implementation merges.',
        'SSO validation keeps rollout on hold.',
        'Priya takes over validation planning.',
      ],
      answerTitle: 'Ownership can transfer while rollout remains blocked.',
      answerBody:
        'Priya owns the next validation step; the receiving team still needs to verify operational access and agree timing.',
      citations: ['01', '02', '03'],
    },
    interpretation: {
      title: 'Make acceptance a concrete conversation.',
      body: [
        'A receiving owner should be able to locate the evidence, identify the next step and name the escalation path. If they cannot, the checklist has exposed useful work still to do.',
      ],
    },
    limitations: [
      'Uncaptured decisions remain missing even when the brief looks complete.',
      'Repository activity alone cannot confirm the deployed state.',
      'Document access does not imply monitoring or production access.',
      'A handover summary does not change ownership or approve pending proposals.',
    ],
    faqs: [
      {
        question: 'What belongs in a software project handover?',
        answer:
          'Include scope, owners, actual release state, key decisions, open work, access and operational checks, risks, next steps and acceptance. Link sources instead of copying every conversation.',
      },
      {
        question: 'Can I use this for a client handover?',
        answer:
          'Yes. Add contractual acceptance criteria and agreed deliverables, and remove internal or restricted content before sharing. Have the relevant owners confirm the client-facing version.',
      },
      {
        question: 'Can an AI-generated brief prove the project is ready?',
        answer:
          'No. It can organize captured evidence and flag gaps. The receiving owner must verify access, operational readiness and acceptance criteria.',
      },
    ],
    relatedRoutes: [
      '/guides/summarize-slack-channels',
      '/guides/weekly-engineering-updates-from-slack-linear-and-github',
    ],
    cta: {
      title: 'Try this with one project.',
      body: 'Start with sources you can share and a question you can verify. Inspect the supporting evidence before distributing the result.',
      label: 'Start free',
      href: '/sign-up',
    },
  },
  {
    slug: 'summarize-slack-channels',
    route: '/guides/summarize-slack-channels',
    title: 'How to summarize Slack channels: Slack recap, AI summary, and cited updates',
    shortTitle: 'Summarize Slack channels',
    summary:
      'Choose Slack conversation summaries, Recaps, a manual recap or a cited cross-tool answer. Check decisions, owners and unresolved questions before you share it.',
    machineSummary:
      'Choose Slack conversation summaries, Recaps, a manual recap or a cited cross-tool answer. Use a reusable summary prompt and check decisions, owners and unresolved questions.',
    nativeConnectors: ['Slack', 'GitHub'],
    topics: ['Summarize Slack channels', 'templates', 'cited work records'],
    answer: {
      title: 'Start with the source boundary of your question.',
      body: 'For a conversation catch-up, use Slack conversation summaries on Pro and above (conversation menu, then Summarize channel or Summarize conversation). Recaps on Business+ and Enterprise+ are a daily sidebar digest of unread channels you choose. Review sources. For a question that also needs email, call or delivery evidence, first check which sources your available tools can access, then generate a bounded answer and verify its citations.',
      checklist: [
        'Decide whether you need a channel recap or a project answer.',
        'Choose a date range and include relevant threads.',
        'Inspect the source behind consequential claims.',
        'Flag missing context and conflicting statements.',
      ],
    },
    context: [
      'A channel summary explains a conversation; a project update may need evidence that never appeared there. Conversation summaries cover one channel or DM. Recaps are a daily sidebar digest of unread channels you choose. Some Slack features can also search connected sources. Check your workspace’s actual capabilities before adding another tool.',
      'Without AI summaries, read a bounded window and its threads, then write decisions, actions and unresolved questions with message links. The template below works for that manual method too.',
    ],
    workflow: [
      {
        index: '01',
        title: 'Try Slack conversation summaries',
        body: 'On desktop, open the channel, click the three dots at the top, and choose Summarize channel or Summarize conversation if it is available. Conversation summaries are on Pro and above. Choose the reporting period and inspect More details for sources. Recaps are separate: on Business+ and Enterprise+, open Recap in the sidebar for a daily digest of unread channels you choose. See Slack’s official guide for current controls and admin settings.',
        output: 'A native summary or Recap with source context.',
      },
      {
        index: '02',
        title: 'Decide whether the answer needs more sources',
        body: 'If your question asks what was discussed, a conversation summary or Recap may be enough. If it asks whether a promise was fulfilled, identify the email, call, document or delivery record that would establish that. Check existing connected-source search before choosing another workflow.',
        output: 'A list of evidence needed to answer the question.',
      },
      {
        index: '03',
        title: 'Confirm Timeline’s capture scope',
        body: 'For a Timeline answer, connect and activate the Slack sources you can share, or use a linked capture channel. Add the authorized outside evidence separately. Check that the relevant records have arrived; connection alone does not make all history searchable.',
        output: 'Verified coverage for the chosen window.',
      },
      {
        index: '04',
        title: 'Ask for a structured summary',
        body: 'In Ask, name the project or channel, start and end times and desired sections. Ask for decisions, action owners and unknowns. The template can also guide a manual recap; it does not configure Slack’s native summary output.',
        output: 'A concise draft with explicit gaps.',
      },
      {
        index: '05',
        title: 'Read the thread behind each conclusion',
        body: 'Open the source and inspect replies that might qualify an early statement. A plan can change during the same thread. Correct unsupported claims and check the destination audience before sharing the summary.',
        output: 'A reviewed answer ready for its audience.',
      },
    ],
    boundaries: [
      {
        provider: 'Slack',
        role: 'Decisions and coordination',
        includes: 'Messages and threads captured from selected channels.',
        boundary:
          'Connect and activate only sources you can share. After capture, Timeline visibility governs access; it does not mirror every reader’s Slack membership.',
      },
      {
        provider: 'Email',
        role: 'Written commitments',
        includes: 'Email deliberately forwarded, CCed or BCCed to the team address.',
        boundary:
          'Timeline does not automatically read your whole inbox. Check recipients and source visibility before forwarding.',
      },
      {
        provider: 'GitHub',
        role: 'Implementation evidence',
        includes:
          'Captured pull requests, reviews, releases and workflow results from selected repositories.',
        boundary:
          'Default-branch commit polling is bounded. A merge or successful workflow does not by itself establish a production deployment.',
      },
    ],
    prompt:
      'Summarize [channel or project] from [start] to [end] in [timezone] using captured evidence. Return decisions, action items with owners, unresolved questions and delivery evidence. Cite claims and distinguish proposals from accepted decisions.',
    toolkit: {
      title: 'Template and worked example',
      introduction:
        'Copy this template into a document or message. The filled example is illustrative; replace its source labels with links to your own evidence.',
      template:
        'Channel / project: [name]\nWindow: [start → end + timezone]\nDecisions: [what was agreed + source]\nActions: [owner + next step + date / unknown]\nUnresolved questions: [question + who can resolve]\nDelivery evidence: [source, or not checked]\nMissing context: [uncaptured sources]\nReview: [claims checked + intended audience]',
      example:
        'Illustrative recap — Acme launch\nDiscussion: The team proposed a Friday rollout [Slack].\nCustomer condition: SSO validation must finish first [email].\nDelivery evidence: Callback PR merged; deployment not verified [GitHub].\nConclusion: Friday is a proposal with a dependency, not a confirmed launch.\nNext question: Who will confirm validation and the final release date?',
      links: [
        {
          label: 'Official Slack AI feature and summary guide',
          href: 'https://slack.com/help/articles/25076892548883-Guide-to-AI-features-in-Slack',
        },
        {
          label: 'Timeline Slack setup and limits',
          href: '/integrations/slack',
        },
        {
          label: 'Capture sources and inspect citations',
          href: '/help/capture',
        },
      ],
    },
    diagram: {
      label: 'Illustrative example · fictional team',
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
          signal: 'Customer requires SSO validation first.',
        },
        {
          provider: 'GitHub',
          stamp: 'Wednesday',
          signal: 'Callback PR merges.',
        },
      ],
      chronology: [
        'Friday rollout is proposed.',
        'Customer requires SSO validation first.',
        'Callback PR merges.',
      ],
      answerTitle: 'A proposed date is not a confirmed release.',
      answerBody:
        'The channel plan has a customer dependency. The merge adds implementation evidence but does not establish deployment or approval.',
      citations: ['01', '02', '03'],
    },
    interpretation: {
      title: 'Choose the smallest workflow that answers the question.',
      body: [
        'A manual recap, a conversation summary or Recaps can be enough. Use a broader captured record when the answer depends on evidence across sources, and keep the source limits visible.',
      ],
    },
    limitations: [
      'Slack feature names and availability can change; its official documentation owns those details.',
      'Timeline answers cover captured, visible evidence rather than all Slack history.',
      'A summary can omit nuance even when it includes citations.',
      'Neither message volume nor a recent statement proves that a decision was approved.',
    ],
    faqs: [
      {
        question: 'Can Slack summarize channels without another app?',
        answer:
          'Slack conversation summaries are on Pro and above: conversation menu, then Summarize channel or Summarize conversation. Recaps are on Business+ and Enterprise+ as a daily sidebar digest of unread channels you choose, not a conversation-menu action. Both are subject to role and administrator settings. Check Slack’s current feature guide. They recap Slack conversations; they are not a cross-tool project update.',
      },
      {
        question: 'Can Slack search beyond messages?',
        answer:
          'Some Slack AI and enterprise search capabilities include connected sources. Availability and source access vary. Check your existing setup before assuming an extra tool is necessary.',
      },
      {
        question: 'Why might a summary miss a decision?',
        answer:
          'The decision may be outside the time window, in an uncaptured thread or source, or unavailable to the reader. It may also be an interpretation error. Inspect the original conversation before expanding access.',
      },
    ],
    relatedRoutes: [
      '/guides/automate-daily-team-updates-in-slack',
      '/guides/weekly-engineering-updates-from-slack-linear-and-github',
    ],
    cta: {
      title: 'Try this with one project.',
      body: 'Start with sources you can share and a question you can verify. Inspect the supporting evidence before distributing the result.',
      label: 'Start free',
      href: '/sign-up',
    },
  },
  {
    slug: 'telegram-summary-bot-for-work-groups',
    route: '/guides/telegram-summary-bot-for-work-groups',
    title: 'How to set up a Telegram summary bot for work groups',
    shortTitle: 'Telegram work-group capture',
    summary:
      'Telegram’s AI summaries recap long channel posts. Bind a work group to capture later messages and voice notes, post the workspace digest there, and answer /ask from the work record.',
    machineSummary:
      'Telegram’s AI summaries recap long channel posts and Instant View pages. Bind a work group so later messages and voice notes join the work record. The scheduled digest posted there is the workspace daily update; use /ask for a focused question. There is no /summary command.',
    nativeConnectors: ['Telegram'],
    topics: ['telegram summary bot', 'telegram ai summary', 'telegram chat summary bot'],
    answer: {
      title: 'Telegram recaps channel posts. Capture the group; the digest is workspace-wide.',
      body: 'Telegram’s documented AI Summaries recap long channel posts and Instant View pages. They are not a digest of a work group. Bind a Telegram group to The Timeline to capture messages sent after the group is linked and transcribe voice notes. A scheduled digest posted to that group is the workspace daily update from team-visible captured work, not a recap of that chat alone. Use /ask to ask a question against team-visible history.',
      checklist: [
        'Bind one work group you can share.',
        'After /link, send a new message and confirm it appears on the timeline.',
        'Enable digest delivery to that bound group.',
        'Ask with /ask, then inspect citations in the web app.',
      ],
    },
    context: [
      'Work groups mix decisions, voice notes and later corrections. Without a record, a follow-up has to reconstruct who agreed, who owns the next step, and whether a voice note changed the plan.',
      'Telegram documents AI summaries for long channel posts and Instant View articles. A Timeline digest is the workspace daily update from team-visible captured work. A bound group is a delivery destination for that same update.',
    ],
    workflow: [
      {
        index: '01',
        title: 'Match the tool to the question',
        body: 'Telegram’s AI summary recaps a long channel post or Instant View page. For decisions and tasks in a work group, bind the group so later messages join the work record. Use /ask for a focused question. Use the digest only if you want the workspace daily update posted into the group. Do not treat those outputs as interchangeable.',
        output: 'A chosen method.',
      },
      {
        index: '02',
        title: 'Bind the group',
        body: 'In Connections, a team admin generates a group link. Add the Timeline bot to the Telegram group. A group admin runs /link <token> in that group. Tokens expire in 15 minutes.',
        output: 'One bound group.',
      },
      {
        index: '03',
        title: 'Confirm capture',
        body: 'Send a new message after the group is linked. Check that it appears on the timeline. Voice notes are transcribed. Messages sent before the bot joined, or before /link, are not captured. The whole Telegram account is not synced.',
        output: 'Verified coverage for new activity.',
      },
      {
        index: '04',
        title: 'Schedule the digest',
        body: 'In Team settings → General → Digest destinations, enable delivery to the bound group and confirm the team timezone. That destination receives the workspace daily update from team-visible captured work, not a recap of that group only. There is no /summary command.',
        output: 'A scheduled destination.',
      },
      {
        index: '05',
        title: 'Ask from the group',
        body: 'Anyone in the bound group can /ask against team-visible history. Telegram replies are compact plain text. Open the web app to inspect citations. Unlinked senders run as a team agent: they may create new team-visible proposals, but cannot revise or approve them, or change canonical records.',
        output: 'A checked question path.',
      },
      {
        index: '06',
        title: 'Keep corrections in the group',
        body: 'Correct a missed or wrong item in the source conversation, then ask again. A digest can mention a pending proposal without applying it.',
        output: 'A repeatable review habit.',
      },
    ],
    boundaries: [
      {
        provider: 'Telegram',
        role: 'Conversation and capture',
        includes:
          'Linked group messages, files, images, audio, and voice memos sent after the group is linked.',
        boundary:
          'Capture is the bound group, not the whole Telegram account. Plain text in a DM asks the agent; use /note for an explicit personal note. Unlinked DMs stay blocked.',
      },
    ],
    prompt:
      'For [project], summarize captured Telegram group messages from [start] to [end] in [timezone]. Return decisions, owners, blockers and next steps. Cite claims and label missing evidence.',
    toolkit: {
      title: 'Template and worked example',
      introduction:
        'Copy this template into a document or message. The filled example is illustrative; replace its source labels with links to your own evidence.',
      template:
        'Group / project: [name]\nWindow and timezone: [start → end]\nDecisions: [what was agreed + source]\nActions: [owner + next step + date / unknown]\nVoice or file evidence: [transcript or file, or not captured]\nUnresolved questions: [question + who can resolve]\nMissing context: [messages before the bot joined, private chats]\nReview: [claims checked + intended audience]',
      example:
        'Illustrative recap: Acme launch group\nDiscussion: Friday customer update was promised [Telegram group].\nVoice note: SSO is still the blocker [transcribed voice memo].\nConclusion: Friday is a commitment with a dependency, not a confirmed send.\nNext question: Who will confirm validation before the update?',
      links: [
        {
          label: 'Telegram capture limits',
          href: '/integrations/telegram',
        },
        {
          label: 'Telegram vs Slack for work',
          href: '/guides/telegram-vs-slack-for-work',
        },
        {
          label: 'Telegram’s AI Summaries (channel posts and Instant View)',
          href: 'https://telegram.org/blog/new-design-ai-summaries',
        },
        {
          label: 'Work and digests',
          href: '/help/work',
        },
      ],
    },
    diagram: {
      label: 'Illustrative example · fictional team',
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
          signal: 'Voice note: SSO is still the blocker.',
        },
        {
          provider: 'Telegram',
          stamp: 'Wednesday',
          signal: 'Hold the send until validation is confirmed.',
        },
      ],
      chronology: [
        'Friday customer update is promised.',
        'Voice note: SSO is still the blocker.',
        'Hold the send until validation is confirmed.',
      ],
      answerTitle: 'A promised update still has a blocker.',
      answerBody:
        'The group committed to Friday, then recorded SSO as a dependency. The later message qualifies the earlier promise.',
      citations: ['01', '02', '03'],
    },
    interpretation: {
      title: 'A recap of a channel post is not a record of the group.',
      body: [
        'Telegram’s AI summary helps you catch up on a long public post. Capture preserves who said what after the group was linked, including voice notes, within that chat’s permission boundary. The digest posted back to the group is still the workspace update.',
      ],
    },
    limitations: [
      'There is no /summary command. The scheduled digest is the workspace daily update. Use /ask for a question about that group or any other team-visible captured work.',
      'Only messages sent after the bot joins and the group is linked are captured.',
      'Telegram channels cannot be bound. Telegram’s AI summaries of channel posts stay in Telegram.',
      'Unlinked senders can /ask team-visible history. They cannot see private or specific-user events, revise proposals, or change canonical records.',
      'Telegram replies omit raw citation ids. Inspect citations in the web app.',
      'The digest posted to a bound group is not filtered to that group. If other sources are captured, they can appear in the same update.',
      'Telegram’s AI summaries cover channel posts and Instant View pages, not this digest.',
    ],
    faqs: [
      {
        question: 'Does Telegram summarize work groups itself?',
        answer:
          'Telegram documents AI summaries for long channel posts and Instant View articles. Check its current blog and FAQ for availability. Those summaries are not a workspace digest of captured work.',
      },
      {
        question: 'Is there a /summary command?',
        answer:
          'No. Enable the workspace daily update on that bound group, or /ask a question. Open the web app when you need citations.',
      },
      {
        question: 'Does binding a group import older messages?',
        answer:
          'No. Capture starts after the bot joins and the group is linked. Messages from before that point are not in the record.',
      },
    ],
    relatedRoutes: ['/guides/telegram-vs-slack-for-work'],
    screenshots: [
      {
        file: '17-timeline-voice-dark.png',
        alt: 'A Telegram voice memo on the timeline with its transcript and original audio.',
        caption:
          'A Telegram voice memo joins the work record with its transcript and the original audio, linked to its source.',
      },
    ],
    cta: {
      title: 'Try this with one group.',
      body: 'Bind a group you can share, send a message you already know, and inspect /ask against that source. Treat the digest as the workspace update, not a recap of that chat.',
      label: 'Start free',
      href: '/sign-up',
    },
  },
  {
    slug: 'telegram-vs-slack-for-work',
    route: '/guides/telegram-vs-slack-for-work',
    title: 'Telegram vs Slack for work',
    shortTitle: 'Telegram vs Slack for work',
    summary:
      'A factual comparison for work: Telegram’s mobile and voice-message features, Slack’s threads, workflow apps and admin controls, and how The Timeline keeps one work record across both.',
    machineSummary:
      'Compare Telegram and Slack for work using each product’s own docs: mobile speed and voice messages on Telegram; threads, Workflow Builder and admin roles on Slack. The Timeline captures selected conversations from both into one cited work record, with the same digest and /ask.',
    nativeConnectors: ['Telegram', 'Slack'],
    topics: ['telegram vs slack', 'telegram for work', 'telegram work group'],
    answer: {
      title: 'Keep the messenger people already use. Keep one work record either way.',
      body: 'Telegram describes itself as a cloud-based mobile and desktop messenger with a focus on speed and security, and documents voice messages as a send type. Slack documents threads, Workflow Builder (paid plans), and workspace or organization admin roles. The Timeline captures linked Telegram groups and selected Slack channels into one chronology, with the same digest and /ask. It does not replace either app.',
      checklist: [
        'Note who already messages on Telegram versus Slack.',
        'Check whether you need threads, workflow apps, or admin roles.',
        'Bind or activate only the conversations you can share.',
        'Ask from either surface against the same captured record.',
      ],
    },
    context: [
      'Work often splits: counterparts already on Telegram, internal discussion on Slack. Searching either app alone hides the other half.',
      'Official docs should decide the comparison. Feature names and plan availability change; the links below point at current help and blog pages.',
    ],
    workflow: [
      {
        index: '01',
        title: 'Compare the surfaces from their own docs',
        body: 'Telegram describes itself as a cloud-based mobile and desktop messenger with a focus on speed and security, and documents voice messages on phones, desktops and watches. Slack documents threads to organize replies, Workflow Builder to automate tasks (paid plans), and workspace owner, admin, and Enterprise org roles.',
        output: 'A short list of needs.',
      },
      {
        index: '02',
        title: 'Keep both if the work already lives in both',
        body: 'Do not move a counterpart off Telegram to match an internal Slack habit, or the reverse. Capture the conversations that contain decisions.',
        output: 'The chats that belong in the record.',
      },
      {
        index: '03',
        title: 'Connect Telegram',
        body: 'A team admin generates a group link in Connections. Add the bot to the group. A group admin runs /link <token>. Capture starts after the group is linked. The whole Telegram account is not synced.',
        output: 'A linked Telegram group.',
      },
      {
        index: '04',
        title: 'Connect Slack',
        body: 'Install Slack and bind the channels you can share. Slack also has a native history connector for selected channels, separate from the conversational bot. After capture, Timeline visibility governs retrieval; it does not mirror every reader’s Slack membership.',
        output: 'Activated Slack sources.',
      },
      {
        index: '05',
        title: 'Use the same digest and /ask',
        body: 'Enable digest delivery to a Slack channel, a bound Telegram group, or both. Each destination receives the same workspace daily update from team-visible captured work. /ask works in a bound Telegram group and in a bound Slack channel. Replies in both messengers are compact; inspect citations in the web app.',
        output: 'One record, two surfaces.',
      },
    ],
    boundaries: [
      {
        provider: 'Telegram',
        role: 'Mobile conversation and capture',
        includes:
          'Linked group messages, files, images, audio, and voice memos sent after the group is linked.',
        boundary:
          'Telegram is a deliberate capture surface, not a passive account-history sync. Unlinked DMs stay blocked. Unlinked group senders can /ask team-visible history only.',
      },
      {
        provider: 'Slack',
        role: 'Workplace discussion and capture',
        includes: 'Messages and threads captured from selected channels.',
        boundary:
          'Connect and activate only sources you can share. After capture, Timeline visibility governs access; it does not mirror every reader’s Slack membership. Native Slack history sync is a separate connector from the conversational bot.',
      },
    ],
    prompt:
      'For [project], review captured Telegram and Slack evidence from [start] to [end] in [timezone]. Return decisions, owners, blockers and next steps. Cite each claim and list conflicts instead of resolving them.',
    toolkit: {
      title: 'Template and worked example',
      introduction:
        'Copy this template into a document or message. The filled example is illustrative; replace its source labels with links to your own evidence.',
      template:
        'Project: [name]\nWindow and timezone: [start → end]\nTelegram: [decisions / voice notes + source]\nSlack: [decisions / threads + source]\nConflicts: [where the two chats disagree]\nNext steps: [action + owner + date, or unknown]\nReview: [claims checked]',
      example:
        'Illustrative brief: Acme launch\nTelegram: Friday customer update promised; SSO named as blocker [group + voice note].\nSlack: Rollout held pending validation [launch thread].\nConflict: none; both chats record the same dependency.\nNext step: Priya to confirm validation; date not recorded.\nReview: Do not describe Friday as a confirmed send.',
      links: [
        {
          label: 'Telegram capture',
          href: '/integrations/telegram',
        },
        {
          label: 'Telegram FAQ (what Telegram is, voice messages)',
          href: 'https://telegram.org/faq',
        },
        {
          label: 'Slack connection and capture limits',
          href: '/integrations/slack',
        },
        {
          label: 'Telegram summary bot for work groups',
          href: '/guides/telegram-summary-bot-for-work-groups',
        },
        {
          label: 'Telegram’s AI Summaries',
          href: 'https://telegram.org/blog/new-design-ai-summaries',
        },
        {
          label: 'Slack threads',
          href: 'https://slack.com/help/articles/115000769927-Use-threads-to-organize-discussions',
        },
        {
          label: 'Slack Workflow Builder',
          href: 'https://slack.com/help/articles/360035692513-Guide-to-Slack-Workflow-Builder',
        },
        {
          label: 'Slack admin roles',
          href: 'https://slack.com/help/articles/360018112273-Types-of-roles-in-Slack',
        },
      ],
    },
    diagram: {
      label: 'Illustrative example · fictional team',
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
          signal: 'Voice note: SSO is still blocking.',
        },
        {
          provider: 'Slack',
          stamp: '10:30',
          signal: 'Launch thread holds the rollout pending validation.',
        },
      ],
      chronology: [
        'Friday update promised to the customer.',
        'Voice note: SSO is still blocking.',
        'Launch thread holds the rollout pending validation.',
      ],
      answerTitle: 'The promise and the hold are both on the record.',
      answerBody:
        'Telegram captured the customer commitment and the voice-note blocker. Slack recorded the same hold in the launch thread. Neither source proves the update was sent.',
      citations: ['01', '02', '03'],
    },
    interpretation: {
      title: 'The Timeline is not a third messenger.',
      body: [
        'Keep Telegram and Slack as the places people already talk. Use Timeline to put selected conversations from both on one chronology, then ask with citations instead of reconstructing the thread by hand.',
      ],
    },
    limitations: [
      'Telegram capture is not an account-history sync and does not import messages from before the group is linked.',
      'Slack native history sync and Slack conversation capture are separate surfaces.',
      'Neither app’s own recap covers evidence that never appeared in that app.',
      'Slack threads, Workflow Builder and admin roles depend on plan and administrator settings. Check Slack’s current help articles for your workspace.',
      'The digest posted to Slack or Telegram is the workspace daily update from team-visible captured work, not a recap of that one chat.',
    ],
    faqs: [
      {
        question: 'Should we move work from Telegram to Slack?',
        answer:
          'Only if Slack’s threads, workflow apps or admin controls are the reason. If counterparts already message on Telegram, keep that group and capture it.',
      },
      {
        question: 'Does The Timeline replace Telegram or Slack?',
        answer:
          'No. It records selected conversations from both. People still talk in the original apps.',
      },
      {
        question: 'Can /ask see both Telegram and Slack?',
        answer:
          'A question retrieves captured, visible evidence from connected sources, including a bound Telegram group and selected Slack channels. Private and specific-user events stay hidden from viewers who cannot see them.',
      },
    ],
    relatedRoutes: [
      '/guides/telegram-summary-bot-for-work-groups',
      '/guides/summarize-slack-channels',
    ],
    screenshots: [
      {
        file: '11-timeline-dark.png',
        alt: 'Work record mixing Slack and Telegram conversation on one chronology.',
        caption:
          'Slack and Telegram conversation sit on the same chronology, so an answer can cite both instead of treating either app as the whole record.',
      },
    ],
    cta: {
      title: 'Try this with one conversation on each side.',
      body: 'Bind a Telegram group you can share and a Slack channel you can share. Ask a question whose answer you already know, and inspect every citation.',
      label: 'Start free',
      href: '/sign-up',
    },
  },
] as const satisfies readonly EditorialGuide[];
