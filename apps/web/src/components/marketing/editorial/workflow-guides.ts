import type { EditorialGuide } from '@/components/marketing/editorial/content';

export const WORKFLOW_GUIDES = [
  {
    slug: 'automate-daily-team-updates-in-slack',
    route: '/guides/automate-daily-team-updates-in-slack',
    title: 'How to automate daily team updates in Slack',
    shortTitle: 'Automate daily team updates',
    summary:
      'Slack Recaps catch you up on unread channels. An async standup asks people to rewrite their day. The Timeline sends a daily update from captured work to a Slack channel, Slack DMs, Telegram, or email.',
    machineSummary:
      'Set up The Timeline daily update from captured work, deliver it to a Slack channel, Slack DMs, a Telegram group, Telegram DMs or email, and review blockers against citations instead of collecting a new standup.',
    nativeConnectors: ['Slack', 'GitHub'],
    topics: ['Automate daily team updates', 'cited work records'],
    answer: {
      title: 'Send the update from work already on the record.',
      body: 'Slack Recaps and conversation summaries catch you up inside Slack. An async standup still asks everyone to write progress by hand. The Timeline assembles a workspace daily update from captured conversations and tools, then a workspace admin can send it to Slack, Telegram, or email.',
      checklist: [
        'Choose the audience and the reporting window.',
        'Connect the Slack channels and tools that already hold the work.',
        'On Home, open Customize updates and pick the delivery destination.',
        'Open Update history after the first run and check a citation you already know.',
      ],
    },
    context: [
      'A useful morning update answers what changed, what needs attention, and who owns the next step. Message counts do not.',
      'Connect the sources you can share, then let The Timeline write the brief from that record. Keep a way for people to correct the source conversation.',
    ],
    contextHeading: 'A morning update should come from the work itself.',
    comparison: {
      title: 'Three kinds of daily update',
      intro:
        'They are not interchangeable. Use The Timeline when the work already lives in captured Slack, GitHub, email, or Telegram.',
      columns: ['Async standup', 'Slack Recaps', 'The Timeline'],
      rows: [
        {
          feature: 'Source',
          cells: [
            'People rewrite progress, blockers, and next steps',
            'Unread Slack channels you choose',
            'Captured conversations and connected tools',
          ],
        },
        {
          feature: 'Where it appears',
          cells: [
            'A Slack canvas, thread, or form',
            'Slack sidebar, Business+ and Enterprise+',
            'A Slack channel, Slack DMs, a Telegram group, Telegram DMs, or email',
          ],
        },
        {
          feature: 'Citations',
          cells: [
            'Whatever people remember to link',
            'Slack conversation context',
            'Highlights and follow-ups that open the source',
          ],
        },
        {
          feature: 'Use when',
          cells: [
            'Important work happens off the record',
            'You need to catch up on unread Slack',
            'The team already talks and ships in connected sources',
          ],
        },
      ],
    },
    workflowHeading: 'Turn captured work into a scheduled brief.',
    workflowIntro:
      'Connect one source, choose delivery, inspect the first run, then keep corrections in the original conversation.',
    workflow: [
      {
        index: '01',
        title: 'Pick the update you actually need',
        body: 'Use Slack Recaps or conversation summaries to catch up inside Slack. Use The Timeline when the morning update should come from captured work across Slack and delivery records.',
        more: {
          href: '/guides/summarize-slack-channels',
          label: 'How to summarize Slack channels',
        },
        output: 'A chosen method and audience.',
      },
      {
        index: '02',
        title: 'Connect one active source',
        body: 'Link an authorized Slack channel or activate selected Slack history. Confirm a recent decision or blocker appears in The Timeline before adding GitHub or email. Capture authorized email or a call if that is where commitments land.',
        output: 'A record that already contains team work.',
      },
      {
        index: '03',
        title: 'Configure delivery',
        body: 'On Home, open Customize updates to preview a daily brief or weekly overview. A workspace admin can send the shared update to a Slack channel, Slack DMs for linked members, a Telegram group, Telegram DMs for linked members, or email. Confirm the team timezone.',
        output: 'A schedule and a destination.',
      },
      {
        index: '04',
        title: 'Inspect the first daily update',
        body: 'Open Update history under Work → Updates after the scheduled run. Review highlights, follow-ups and linked work. Open a source you already know. An empty section can mean missing capture, not an absence of work.',
        output: 'A checked first update.',
      },
      {
        index: '05',
        title: 'Keep corrections in the source',
        body: 'Ask owners to correct a missing or inaccurate item in the original conversation, then let the next run pick it up. A daily update can mention a pending proposal without applying it. For a one-off project brief, use Ask.',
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
        more: { href: '/integrations/slack', label: 'Slack capture setup' },
      },
      {
        provider: 'Email',
        role: 'Written commitments',
        includes: 'Email deliberately forwarded, CCed or BCCed to the team address.',
        boundary:
          'The Timeline does not automatically read your whole inbox. Check recipients and source visibility before forwarding.',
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
      title: 'The update is useful when a blocker has an owner.',
      body: [
        'If readers still ask the same clarifying question every morning, improve capture or the destination before adding more summary text.',
      ],
    },
    limitations: [
      'Unrecorded calls and private work outside the shared scope are absent.',
      'Delivery needs working connections and destination permissions.',
      'The scheduled brief is not a custom Ask prompt. Use Customize updates to change it.',
      'Missing captured activity is not evidence that someone did no work.',
    ],
    faqs: [
      {
        question: 'Is an automated daily update the same as an async standup?',
        answer:
          'No. An async standup collects fresh answers from people. The Timeline update uses recorded activity. Slack Recaps are catch-up in Slack, not a team update.',
        more: {
          href: '/guides/summarize-slack-channels',
          label: 'How Slack recaps work',
        },
      },
      {
        question: 'Can I customize the scheduled digest with an Ask prompt?',
        answer:
          'Use Ask for a one-off answer. To change the recurring briefing, use Customize updates on Home.',
      },
      {
        question: 'What if a teammate has no activity in the update?',
        answer:
          'Check source coverage and ask the person. Missing captured activity is not evidence that someone did no work.',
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
      title: 'Send tomorrow’s update from the record.',
      body: 'Connect one Slack channel you can share, turn on Customize updates, and check the first run against a message you already know.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'slack',
  },
  {
    slug: 'track-action-items-meetings-slack-email',
    route: '/guides/track-action-items-meetings-slack-email',
    title: 'How to track action items across meetings, Slack, and email',
    shortTitle: 'Track action items across conversations',
    summary:
      'Keep one action record with an owner, due date, status, and source. The Timeline retrieves the meeting, Slack, and email trail so you can reconcile later corrections before you close the task.',
    machineSummary:
      'Capture meetings, Slack, and forwarded email in The Timeline, extract each action with owner, agreed date, status and source, then review proposed task changes before they become the accepted record.',
    nativeConnectors: ['Slack'],
    topics: ['Track action items across conversations', 'cited work records'],
    answer: {
      title: 'One action. One owner. Links back to the commitment.',
      body: 'Write each action as a verb and an observable result. Attach a confirmed owner, a due date only when someone agreed it, the latest supported status, and source links. A meeting suggestion becomes a commitment when someone accepts it. A later Slack or email message may change the date without proving the work is done. The Timeline keeps that trail together so you can review proposed task changes instead of creating duplicates.',
      checklist: [
        'Capture the meeting, Slack channel, and email that hold the commitment.',
        'Record the action, owner, agreed date, and source.',
        'Keep dates unknown when nobody agreed them.',
        'Require evidence or owner confirmation before closing the task.',
      ],
    },
    context: [
      'Meeting notes can name a task, email can move the deadline, and Slack can report progress. Tracking only the meeting leaves stale work. Treating every mention as a new task creates duplicates.',
      'Put the conversations on The Timeline, extract the action list in Ask, then review proposed task changes before they become the accepted record.',
    ],
    contextHeading: 'Commitments scatter across meetings, Slack, and email.',
    comparison: {
      title: 'Where the action should live',
      intro:
        'The list can be a tracker you already use. The Timeline is the cited trail that keeps it honest.',
      columns: ['Notes only', 'A tracker without sources', 'The Timeline'],
      rows: [
        {
          feature: 'Original commitment',
          cells: [
            'Buried in a transcript',
            'Copied once, then drifted',
            'Linked from the task to the meeting, Slack, or email',
          ],
        },
        {
          feature: 'Later correction',
          cells: [
            'Easy to miss',
            'Overwrites the date with no history',
            'Visible as a revision; applied only after review',
          ],
        },
        {
          feature: 'Done',
          cells: [
            'Implied when discussion stops',
            'Checked off without the deliverable',
            'Closed with the owner’s confirmation or the delivered result',
          ],
        },
      ],
    },
    workflowHeading: 'Capture, extract, then reconcile.',
    workflowIntro:
      'Get the sources on the record first. Then one action list can stay current as Slack and email correct the meeting.',
    workflow: [
      {
        index: '01',
        title: 'Capture the commitment',
        body: 'Use an authorized meeting transcript or notes, connect the Slack channel, and forward the needed email to your team address. Confirm each source is visible to the people who will review the task.',
        output: 'A searchable source for each commitment.',
      },
      {
        index: '02',
        title: 'Extract actions with acceptance criteria',
        body: 'In Ask, request the action, owner, date, and supporting quote. “Investigate export errors” needs a result such as an explanation and a next step. Keep “we should consider” separate from accepted assignments.',
        output: 'A draft list with unknown fields marked.',
      },
      {
        index: '03',
        title: 'Reconcile later changes',
        body: 'Search the same project and people across the window. Compare the original agreement with corrections, rescheduling, and completion messages.',
        output: 'One current interpretation per action.',
      },
      {
        index: '04',
        title: 'Review proposed task changes',
        body: 'Inspect proposed task or record changes before accepting them. A cited answer is not itself a task write.',
        more: { href: '/how-it-works', label: 'How Approvals work' },
        output: 'A reviewed task record.',
      },
      {
        index: '05',
        title: 'Verify completion',
        body: 'Link the delivered result or the owner’s confirmation. If chat says “sent” and the recipient says it is incomplete, keep that conflict. Do not close an item because discussion went quiet.',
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
          'The Timeline does not automatically read your whole inbox. Check recipients and source visibility before forwarding.',
      },
      {
        provider: 'Meetings',
        role: 'Discussion and assigned next steps',
        includes: 'Captured meeting transcripts and notes.',
        boundary:
          'Use an authorized transcript or a consent-gated meeting bot. A transcript can misattribute a speaker or miss a correction; verify important commitments.',
      },
    ],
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
        'Another person should be able to tell what result is owed, who owns it, and what evidence would close it.',
      ],
    },
    limitations: [
      'Only captured and visible sources can support the list.',
      'A transcript may contain speaker or date errors.',
      '“Done” in chat can describe a partial result.',
      'A retrieved answer does not write to an external task tracker by itself.',
    ],
    faqs: [
      {
        question: 'Should every meeting action become a task?',
        answer:
          'No. Record decisions, ideas, and commitments separately. Create or accept a task when there is actionable work and enough evidence of responsibility.',
      },
      {
        question: 'What if two people appear to own the action?',
        answer:
          'Keep the ownership conflict visible and ask them to confirm a single accountable owner.',
      },
      {
        question: 'Does extracting action items update an external tracker?',
        answer:
          'A retrieved answer does not write to a task tracker. Eligible Timeline updates can apply under workspace policy.',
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
      title: 'Put the next commitment on the record.',
      body: 'Connect the channel, forward the email, and capture the call. Ask for the action list, then review what The Timeline proposes before you close anything.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'slack',
  },
  {
    slug: 'software-project-handover-checklist-template',
    route: '/guides/software-project-handover-checklist-template',
    title: 'Project handover checklist and template for software teams',
    shortTitle: 'Prepare a software project handover',
    summary:
      'A software handover is complete when the receiving owner can continue the work. Use this checklist for delivery state, decisions, access, and next steps. The Timeline drafts a cited brief from captured sources; people still verify access and production.',
    machineSummary:
      'Draft a software project handover in The Timeline from captured Slack, GitHub, and meeting evidence covering delivery state, decisions, owners, blockers and next steps, then have the receiving owner verify access and the next action.',
    nativeConnectors: ['Slack', 'GitHub'],
    topics: ['Prepare a software project handover', 'cited work records'],
    answer: {
      title: 'The receiving owner must be able to continue tomorrow.',
      body: 'A handover needs current scope, release state, owners, open decisions, risks, access checks, and the next action. Ask The Timeline for a cited draft from captured Slack, GitHub, and calls. Then have the receiving owner verify repository, tracker, and monitoring access, and explain the next step back to you. A document alone does not establish readiness.',
      checklist: [
        'Name the outgoing and receiving owners and the cutoff.',
        'Separate merged, released, and customer-verified work.',
        'List access checks without writing passwords or tokens.',
        'Agree the next action and how long the outgoing owner stays available.',
      ],
    },
    context: [
      'Handovers fail when they list files and skip why a decision was made, or which release is actually live.',
      'The Timeline can assemble the cited chronology. Access, production verification, and acceptance still need people.',
    ],
    contextHeading: 'A handover fails when the record is in someone’s head.',
    comparison: {
      title: 'What a software handover has to cover',
      intro:
        'Treat this as the checklist. The Timeline fills the evidence column from captured sources.',
      columns: ['Must include', 'The Timeline can draft'],
      rows: [
        {
          feature: 'Delivery state',
          cells: [
            'Merged versus released versus verified',
            'Cited GitHub pull requests, releases, and workflow results',
          ],
        },
        {
          feature: 'Decisions',
          cells: [
            'Choice, reason, and who confirmed it',
            'Slack threads and captured calls, with sources',
          ],
        },
        {
          feature: 'Access',
          cells: [
            'Repo, tracker, monitoring, runbook: verified or pending',
            'Not this. The receiving owner checks access in the normal process.',
          ],
        },
        {
          feature: 'Next action',
          cells: [
            'Owner, action, date, and support window',
            'Open work and blockers from the captured record',
          ],
        },
      ],
    },
    workflowHeading: 'Hand over a project you can actually leave.',
    workflowIntro:
      'Fix the boundary, reconstruct delivery, explain decisions, check access, then walk through the next action.',
    workflow: [
      {
        index: '01',
        title: 'Fix the handover boundary',
        body: 'Name the project, scope, cutoff, outgoing owner, and receiving owner. Say whether this is an internal transfer, client delivery, or temporary cover. List what is out of scope.',
        output: 'A clear transfer of responsibility.',
      },
      {
        index: '02',
        title: 'Reconstruct delivery state',
        body: 'Ask The Timeline for a cited chronology of task state, merged changes, releases, and remaining blockers. Confirm the deployed version through the team’s trusted release process.',
        output: 'A status statement that separates code and delivery.',
      },
      {
        index: '03',
        title: 'Explain decisions and open questions',
        body: 'Record important choices, rejected alternatives, customer commitments, and pending approvals. Give every open question an owner.',
        output: 'Context the receiving owner can challenge.',
      },
      {
        index: '04',
        title: 'Check operational access',
        body: 'Have the receiving owner verify repository, tracker, monitoring, and runbook access. Record whether each check passed. Do not write passwords, tokens, or private invitation links.',
        output: 'An access checklist with gaps assigned.',
      },
      {
        index: '05',
        title: 'Walk through the next action',
        body: 'Ask the receiving owner to describe the next delivery step and the response to a realistic incident. Agree an acknowledgement and how long the outgoing owner remains available.',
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
          'Use an authorized transcript or a consent-gated meeting bot. A transcript can misattribute a speaker or miss a correction.',
      },
    ],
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
      title: 'Acceptance is a conversation, not a file.',
      body: [
        'If the receiving owner cannot find the evidence, name the next step, or name the escalation path, the checklist has more work to do.',
      ],
    },
    limitations: [
      'Uncaptured decisions stay missing even when the brief looks complete.',
      'Repository activity alone cannot confirm the deployed state.',
      'Document access does not imply monitoring or production access.',
      'A handover summary does not change ownership or approve pending proposals.',
    ],
    faqs: [
      {
        question: 'What belongs in a software project handover?',
        answer:
          'Scope, owners, actual release state, key decisions, open work, access and operational checks, risks, next steps, and acceptance. Link sources instead of copying every conversation.',
      },
      {
        question: 'Can I use this for a client handover?',
        answer:
          'Yes. Add contractual acceptance criteria, remove internal content, and have the relevant owners confirm the client-facing version.',
      },
      {
        question: 'Can an AI-generated brief prove the project is ready?',
        answer:
          'No. The Timeline can organize captured evidence and flag gaps. The receiving owner must verify access, operational readiness, and acceptance.',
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
      title: 'Draft the handover from the record.',
      body: 'Connect the project’s Slack channel and repository, ask for a cited brief as of the cutoff, then walk the receiving owner through access and the next action.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'slack',
  },
  {
    slug: 'summarize-slack-channels',
    route: '/guides/summarize-slack-channels',
    title: 'How to summarize Slack channels: Slack recap, AI summary, and cited updates',
    shortTitle: 'Summarize Slack channels',
    summary:
      'Use Slack conversation summaries or Recaps to catch up on Slack. Use The Timeline when the answer also needs email, calls, or GitHub, with citations you can open.',
    machineSummary:
      'Choose Slack conversation summaries or Recaps for a Slack catch-up, or ask The Timeline for a cited recap across captured Slack and other sources, then inspect decisions, owners and unresolved questions.',
    nativeConnectors: ['Slack', 'GitHub'],
    topics: ['Summarize Slack channels', 'cited work records'],
    answer: {
      title: 'Slack recaps a channel. The Timeline recaps the work.',
      body: 'On Pro and above, open the channel, use the conversation menu, and choose Summarize channel or Summarize conversation. Recaps on Business+ and Enterprise+ are a daily sidebar digest of unread channels you choose. Those stay inside Slack. Connect the channels you can share to The Timeline, add the email, call, or GitHub evidence the question needs, and ask with a date range. The answer cites each source.',
      checklist: [
        'Connect the Slack channels that hold the project.',
        'Add the email, call, or delivery record the recap still needs.',
        'Ask The Timeline for the decision, owner, and unresolved questions.',
        'Inspect the source behind every consequential claim.',
      ],
    },
    context: [
      'A channel summary explains a conversation. A project update may depend on a file, email, or pull request that never appeared in that channel.',
      'Slack recaps the conversation you missed. The Timeline recaps the work: captured Slack plus the email, call, or delivery record that proves whether a promise landed.',
    ],
    contextHeading: 'A channel recap is not a project recap.',
    comparison: {
      title: 'Which recap answers the question',
      intro:
        'Slack owns conversation catch-up. The Timeline owns a cited project recap from captured sources.',
      columns: ['Conversation summaries', 'Recaps', 'The Timeline'],
      rows: [
        {
          feature: 'Scope',
          cells: [
            'One channel or DM',
            'Unread channels you choose',
            'Captured Slack plus email, calls, and delivery records',
          ],
        },
        {
          feature: 'Plan',
          cells: ['Pro and above', 'Business+ and Enterprise+', 'A Timeline workspace'],
        },
        {
          feature: 'Where you run it',
          cells: [
            'Conversation menu: Summarize channel or Summarize conversation',
            'Recap in the Slack sidebar',
            'Ask in the web app, or /ask in a bound Slack channel',
          ],
        },
        {
          feature: 'Use when',
          cells: [
            'You need to catch up on that conversation',
            'You missed several channels',
            'The answer depends on more than Slack, and claims need citations',
          ],
        },
      ],
    },
    workflowHeading: 'Ask the work record, not only the channel.',
    workflowIntro:
      'Slack can catch you up on a conversation. Connect The Timeline when the recap has to cite work that never appeared in that channel.',
    workflow: [
      {
        index: '01',
        title: 'Know what Slack recaps',
        body: 'On Pro and above, the conversation menu offers Summarize channel or Summarize conversation. Recaps on Business+ and Enterprise+ are a sidebar digest of unread channels you choose. Both stay inside Slack. See Slack’s official guide for current controls.',
        output: 'A clear split: Slack catch-up versus a cited work recap.',
      },
      {
        index: '02',
        title: 'Connect the Slack channels you can share',
        body: 'Activate those sources in The Timeline, or use a linked capture channel. Confirm a known message appears before asking. Connection alone does not make all history searchable.',
        output: 'Verified Slack coverage for the chosen window.',
      },
      {
        index: '03',
        title: 'Add the evidence the channel never held',
        body: 'If the question asks whether a promise was fulfilled, add authorized email, a call, or GitHub. Name those sources; do not assume Slack mentioned them.',
        output: 'The extra sources the recap still needs.',
      },
      {
        index: '04',
        title: 'Ask for decisions, owners, and gaps',
        body: 'In Ask, name the project or channel, the start and end times, and the sections you need. Require citations. Distinguish proposals from accepted decisions.',
        output: 'A concise draft with explicit gaps.',
      },
      {
        index: '05',
        title: 'Read the thread behind each conclusion',
        body: 'Open the source. A plan can change in the same thread. Correct unsupported claims before you share the recap.',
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
        more: { href: '/integrations/slack', label: 'Slack capture setup' },
      },
      {
        provider: 'Email',
        role: 'Written commitments',
        includes: 'Email deliberately forwarded, CCed or BCCed to the team address.',
        boundary:
          'The Timeline does not automatically read your whole inbox. Check recipients and source visibility before forwarding.',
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
      title: 'Use the smallest recap that answers the question.',
      body: [
        'A conversation summary or Recaps can be enough. Widen to The Timeline when the answer depends on evidence Slack never saw.',
      ],
    },
    limitations: [
      'Slack feature names and availability can change; Slack’s documentation owns those details.',
      'Timeline answers cover captured, visible evidence rather than all Slack history.',
      'A summary can omit nuance even when it includes citations.',
      'Neither message volume nor a recent statement proves that a decision was approved.',
    ],
    faqs: [
      {
        question: 'Can Slack summarize channels without another app?',
        answer:
          'Slack conversation summaries are on Pro and above: conversation menu, then Summarize channel or Summarize conversation. Recaps are on Business+ and Enterprise+ as a daily sidebar digest of unread channels you choose. Both depend on role and administrator settings. They recap Slack conversations; they are not a cross-tool project update.',
      },
      {
        question: 'Can Slack search beyond messages?',
        answer:
          'Some Slack AI and enterprise search capabilities include connected sources. Availability varies. Check your workspace before assuming you need another tool.',
      },
      {
        question: 'Why might a summary miss a decision?',
        answer:
          'The decision may be outside the time window, in an uncaptured thread, or unavailable to the reader. Inspect the original conversation before expanding access.',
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
      title: 'Recap the channel, then ask the project.',
      body: 'Connect one Slack channel you can share. Ask a question whose answer you already know, and open every citation.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'slack',
  },
  {
    slug: 'telegram-summary-bot-for-work-groups',
    route: '/guides/telegram-summary-bot-for-work-groups',
    title: 'How to set up a Telegram summary bot for work groups',
    shortTitle: 'Telegram work-group capture',
    summary:
      'Telegram’s AI summaries recap long channel posts, not work groups. Bind The Timeline bot to capture later messages and voice notes, ask with /ask, and post the workspace daily update into that group.',
    machineSummary:
      'Telegram’s AI summaries recap long channel posts and Instant View pages, not work groups. Bind a Telegram group with /link so later messages and voice notes join The Timeline. Use /ask in the group. The scheduled digest posted there is the workspace daily update. There is no /summary command.',
    nativeConnectors: ['Telegram'],
    topics: ['telegram summary bot', 'telegram ai summary', 'telegram chat summary bot'],
    answer: {
      title: 'Telegram recaps channel posts. The Timeline captures the work group.',
      body: 'Telegram documents AI summaries for long channel posts and Instant View pages. They are not a digest of a work group. Add The Timeline bot, run /link, and later messages and voice notes join a shared work record. Anyone in the bound group can /ask. A workspace admin can post the daily update to that same group. There is no /summary command.',
      checklist: [
        'Bind one work group you can share.',
        'After /link, send a new message and confirm it appears on the timeline.',
        'Ask with /ask, then inspect citations in the web app.',
        'Enable digest delivery to that bound group.',
      ],
    },
    context: [
      'Work groups mix decisions, voice notes, and later corrections. Without a record, the next person has to reconstruct who agreed, who owns the next step, and whether a voice note changed the plan.',
      'Almost nothing else captures a Telegram work group into a searchable, shared work record. Bind the group once. The conversation stays in Telegram. The record lives in The Timeline.',
    ],
    contextHeading: 'Work is lost in busy Telegram groups.',
    comparison: {
      title: 'Telegram AI summaries versus The Timeline',
      intro:
        'Telegram’s own summaries help you catch up on a long public post. They do not replace a work-group record.',
      columns: ['Telegram AI Summaries', 'The Timeline'],
      rows: [
        {
          feature: 'What it covers',
          cells: [
            'Long channel posts and Instant View pages',
            'Bound group messages, files, images, audio, and voice memos sent after /link',
          ],
        },
        {
          feature: 'Work groups',
          cells: ['Not a group digest', 'Capture starts after the group is linked'],
        },
        {
          feature: 'Voice notes',
          cells: [
            'Not stored as a shared work record',
            'Transcribed onto the timeline with the original audio',
          ],
        },
        {
          feature: 'Ask later',
          cells: ['Stay in that Telegram post', '/ask against team-visible captured work'],
        },
        {
          feature: 'Daily update',
          cells: ['None', 'Workspace daily update posted to the bound group'],
        },
      ],
    },
    workflowHeading: 'Bind a work group in five steps.',
    workflowIntro:
      'Add the bot, run /link, confirm a new message appears, then /ask and optionally post the daily update.',
    workflow: [
      {
        index: '01',
        title: 'Add the Timeline bot',
        body: 'In Connections, a team admin generates a group link. Add the Timeline bot to the Telegram group. Telegram channels cannot be bound.',
        output: 'The bot is in the group.',
      },
      {
        index: '02',
        title: 'Run /link',
        body: 'A group admin runs /link <token> in that group. Tokens expire in 15 minutes. Generate a new token if this one lapses.',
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
        title: 'Ask from the group',
        body: 'Anyone in the bound group can /ask against team-visible history. Telegram replies are compact plain text. Open the web app to inspect citations. Unlinked senders run as a team agent: they may create new team-visible proposals, but cannot revise or approve them, or change canonical records.',
        output: 'A checked question path.',
      },
      {
        index: '05',
        title: 'Post the daily update',
        body: 'Enable digest delivery to the bound group. That destination receives the workspace daily update from team-visible captured work, not a recap of that group only.',
        more: {
          href: '/guides/automate-daily-team-updates-in-slack',
          label: 'Automate daily team updates',
        },
        output: 'A scheduled destination.',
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
      title: 'Keep talking in Telegram. Keep the record in The Timeline.',
      body: [
        'Telegram’s AI summary helps you catch up on a long public post. Capture preserves who said what after the group was linked, including voice notes. The digest posted back to the group is still the workspace update.',
      ],
    },
    limitations: [
      'There is no /summary command. Use /ask, or enable the workspace daily update.',
      'Only messages sent after the bot joins and the group is linked are captured.',
      'Telegram channels cannot be bound. Telegram’s AI summaries of channel posts stay in Telegram.',
      'The digest posted to a bound group is the workspace daily update, not a recap of that chat only. Telegram replies omit raw citation ids; inspect citations in the web app.',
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
        more: {
          href: '/guides/automate-daily-team-updates-in-slack',
          label: 'Automate daily team updates',
        },
      },
      {
        question: 'Does binding a group import older messages?',
        answer:
          'No. Capture starts after the bot joins and the group is linked. Messages from before that point are not in the record.',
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
      {
        file: '33-digest-dark.png',
        alt: 'Daily workspace update with highlights, status, follow-ups, new tasks and upcoming calendar.',
        caption:
          'The digest posted to a bound group is the workspace daily update from captured work, not a recap of that chat only.',
      },
    ],
    cta: {
      title: 'Bind one work group.',
      body: 'Add the bot, run /link, send a message you already know, and /ask against that source. Treat the digest as the workspace update.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'telegram',
  },
  {
    slug: 'telegram-vs-slack-for-work',
    route: '/guides/telegram-vs-slack-for-work',
    title: 'Telegram vs Slack for work',
    shortTitle: 'Telegram vs Slack for work',
    summary:
      'Telegram is a fast mobile messenger with voice messages. Slack documents threads, Workflow Builder, and admin roles. Keep both if the work already lives in both. The Timeline captures selected conversations from each into one cited record.',
    machineSummary:
      'Compare Telegram and Slack for work using each product’s own docs, then connect linked Telegram groups and selected Slack channels to The Timeline so the same digest and /ask can cite both.',
    nativeConnectors: ['Telegram', 'Slack'],
    topics: ['telegram vs slack', 'telegram for work', 'telegram work group'],
    answer: {
      title: 'Keep the messenger people already use. Keep one work record either way.',
      body: 'Telegram describes itself as a cloud-based mobile and desktop messenger with a focus on speed and security, and documents voice messages as a send type. Slack documents threads, Workflow Builder on paid plans, and workspace or organization admin roles. The Timeline captures linked Telegram groups and selected Slack channels into one chronology, with the same digest and /ask. It does not replace either app.',
      checklist: [
        'Note who already messages on Telegram versus Slack.',
        'Check whether you need threads, workflow apps, or admin roles.',
        'Bind or activate only the conversations you can share.',
        'Ask from either surface against the same captured record.',
      ],
    },
    context: [
      'Work often splits: counterparts already on Telegram, internal discussion on Slack. Searching either app alone hides the other half.',
      'Do not move a counterpart off Telegram to match an internal Slack habit. Capture both. Official docs should decide the comparison; feature names and plan availability change.',
    ],
    contextHeading: 'The work already lives in both messengers.',
    comparison: {
      title: 'What each product is for',
      intro:
        'Facts below follow each vendor’s own help and blog pages. The Timeline is the shared record, not a third messenger.',
      columns: ['Telegram', 'Slack', 'The Timeline'],
      rows: [
        {
          feature: 'Product shape',
          cells: [
            'Cloud messenger for mobile and desktop, with a focus on speed and security',
            'Workplace chat with channels, threads, and admin roles',
            'Cited work record from the conversations you connect',
          ],
        },
        {
          feature: 'Voice',
          cells: [
            'Voice messages on phones, desktops, and watches',
            'Voice clips where your workspace enables them',
            'Telegram voice memos transcribed onto the timeline',
          ],
        },
        {
          feature: 'Structure',
          cells: [
            'Groups and channels',
            'Threads, Workflow Builder on paid plans, workspace and org admin roles',
            'One chronology across bound Telegram groups and selected Slack channels',
          ],
        },
        {
          feature: 'Ask and digest',
          cells: [
            'Telegram AI summaries cover channel posts and Instant View pages',
            'Conversation summaries and Recaps stay inside Slack',
            'The same /ask and workspace daily update on both surfaces',
          ],
        },
      ],
    },
    workflowHeading: 'Connect both, then ask once.',
    workflowIntro:
      'Keep Telegram and Slack as the places people talk. Bind the chats that hold decisions.',
    workflow: [
      {
        index: '01',
        title: 'Compare the surfaces from their own docs',
        body: 'Telegram describes itself as a cloud-based mobile and desktop messenger with a focus on speed and security, and documents voice messages on phones, desktops and watches. Slack documents threads to organize replies, Workflow Builder to automate tasks on paid plans, and workspace owner, admin, and Enterprise org roles.',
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
        body: 'Bind the Telegram group you can share. Capture starts after the group is linked, not as an account-wide sync.',
        more: {
          href: '/guides/telegram-summary-bot-for-work-groups',
          label: 'How to bind a Telegram group',
        },
        output: 'A linked Telegram group.',
      },
      {
        index: '04',
        title: 'Connect Slack',
        body: 'Install Slack and activate the channels you can share. Native history sync is separate from the conversational bot.',
        more: { href: '/integrations/slack', label: 'Slack capture setup' },
        output: 'Activated Slack sources.',
      },
      {
        index: '05',
        title: 'Use the same digest and /ask',
        body: 'Enable digest delivery to a Slack channel, a bound Telegram group, or both. Each destination receives the same workspace daily update. /ask works on both surfaces; inspect citations in the web app.',
        more: {
          href: '/guides/automate-daily-team-updates-in-slack',
          label: 'Automate daily team updates',
        },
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
        more: {
          href: '/guides/telegram-summary-bot-for-work-groups',
          label: 'Telegram bind steps',
        },
      },
      {
        provider: 'Slack',
        role: 'Workplace discussion and capture',
        includes: 'Messages and threads captured from selected channels.',
        boundary:
          'Connect and activate only sources you can share. After capture, Timeline visibility governs access; it does not mirror every reader’s Slack membership. Native Slack history sync is a separate connector from the conversational bot.',
        more: { href: '/integrations/slack', label: 'Slack capture setup' },
      },
    ],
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
        'Keep Telegram and Slack as the places people already talk. Use The Timeline to put selected conversations from both on one chronology, then ask with citations instead of reconstructing the thread by hand.',
      ],
    },
    limitations: [
      'Telegram capture is not an account-history sync and does not import messages from before the group is linked.',
      'Slack native history sync and Slack conversation capture are separate surfaces.',
      'Neither app’s own recap covers evidence that never appeared in that app.',
      'Slack threads, Workflow Builder and admin roles depend on plan and administrator settings. The digest posted to Slack or Telegram is the workspace daily update, not a recap of that one chat.',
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
      title: 'Capture one conversation on each side.',
      body: 'Bind a Telegram group you can share and a Slack channel you can share. Ask a question whose answer you already know, and inspect every citation.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'telegram',
  },
] as const satisfies readonly EditorialGuide[];
