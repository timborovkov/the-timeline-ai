import type { EditorialGuide } from '@/components/marketing/editorial/content';

export const GRANOLA_GUIDE: EditorialGuide = {
  slug: 'granola-meeting-notes-with-slack-email-and-project-updates',
  route: '/guides/granola-meeting-notes-with-slack-email-and-project-updates',
  title: 'Use Granola meeting notes alongside Slack, email and project updates',
  shortTitle: 'Connect Granola notes to the team’s work',
  summary:
    'Bring selected meeting context into your team’s work record, so a promise made on a call stays connected to later discussion, changed plans and delivery progress.',
  machineSummary:
    'Bring selected meeting context into your team’s work record, so a promise made on a call stays connected to later discussion, changed plans and delivery progress.',
  nativeConnectors: ['Granola', 'Slack', 'GitHub'],
  topics: ['Granola team context', 'customer call preparation', 'meeting follow-ups'],
  answer: {
    title: 'Keep the meeting connected to what happens next',
    body: 'Connect a Granola folder to Timeline, then include the relevant Slack channel, forwarded email and delivery source. Your team can ask about the work across those captured sources, including teammates who were not on the call.',
    checklist: [],
  },
  contextHeading: 'When sharing the notes is only the first step',
  context: [
    'If your team only needs to read the meeting notes, sharing them in Granola may be enough. This walkthrough is for work that continues elsewhere: a customer changes the date by email, the team discusses the change in Slack, and a pull request records part of the delivery.',
    'Keep taking and editing notes in Granola. Timeline captures the folders you select and connects that meeting context with the other work your team chooses to include.',
  ],
  workflowHeading: 'Try it with one customer or project',
  workflowIntro:
    'Start with the sources needed for one question. You do not need every meeting or every channel.',
  workflow: [
    {
      index: '01',
      title: 'Choose a Granola folder your team can share',
      body: 'In Timeline Connections → Sources, connect a personal or workspace Granola API key and select a customer or project folder. Subfolders are included. Review summaries before sharing: captured summaries and available transcripts become team-visible, and summaries can contain information from private notes even though the separate private-note fields are excluded. Choose Last 30 days or New notes only, then have a workspace admin activate the shared folders. History uses the note’s creation date at activation. Disconnecting stops future capture; it does not erase retained copies.',
      output: '',
      more: {
        href: '/integrations/granola#setup',
        label: 'Create an API key and connect Granola',
      },
    },
    {
      index: '02',
      title: 'Include the conversations and delivery work',
      body: 'Connect the relevant Slack channel, forward the customer’s follow-up email to your Timeline team address, and select the GitHub repository or Linear team that holds the delivery work. Each source keeps its own history and capture limits.',
      output: '',
      more: [
        {
          href: '/help/slack',
          label: 'Connect Slack conversations',
        },
        {
          href: '/help/capture',
          label: 'Add email and other context',
        },
      ],
    },
    {
      index: '03',
      title: 'Ask what changed before the next call',
      body: 'Ask “What did we promise, what changed, and what should I tell the customer?” Open each citation. A Granola summary is generated or edited material; an available transcript is captured separately. A merged pull request supports a code change, but does not by itself prove the customer received a working delivery.',
      output: '',
    },
    {
      index: '04',
      title: 'Follow the commitment through to the work',
      body: 'Open any linked task or project to inspect its current state and source history. Captured commitments can support proposals. Eligible changes apply under workspace policy; changes that need a decision wait in Approvals. Teammates can ask follow-up questions using the evidence they can access. Keep editing meeting notes in Granola and source-owned issue fields in the delivery tool.',
      output: '',
      more: {
        href: '/use-cases/task-board',
        label: 'Follow through on commitments',
      },
    },
  ],
  diagram: {
    label: 'Example: a customer follow-up',
    query: 'What did we promise, what changed, and what should I tell the customer?',
    sources: [
      {
        provider: 'Granola',
        stamp: 'Monday’s call',
        signal: 'Meeting summary: the team commits to a pilot export on Thursday.',
      },
      {
        provider: 'Email',
        stamp: 'Tuesday',
        signal: 'The customer asks for Friday instead.',
      },
      {
        provider: 'Slack',
        stamp: 'Tuesday afternoon',
        signal: 'The owner agrees to Friday and says the export still needs a delivery check.',
      },
      {
        provider: 'GitHub',
        stamp: 'Thursday',
        signal: 'The export fix merges; no customer delivery is recorded.',
      },
    ],
    chronology: [
      'Thursday was the original commitment.',
      'The customer requested Friday and the owner accepted.',
      'The fix merged, but delivery still needs confirmation.',
    ],
    answerTitle: 'Friday is agreed; confirm delivery before calling it complete.',
    answerBody:
      'The meeting summary records the original promise. Email and Slack support the revised date. GitHub shows the fix merged, not that the customer received the export. Ask the owner to confirm the delivery check before the next call.',
    citations: ['01', '02', '03', '04'],
  },
  boundaries: [],
  limitations: [],
  faqs: [
    {
      question: 'Can we keep using Granola for meetings?',
      answer:
        'Yes. Continue taking, editing and organizing notes in Granola. Timeline captures selected summaries and available transcripts; it does not edit or delete the original notes.',
    },
    {
      question: 'Does everyone need their own Granola connection?',
      answer:
        'An authorized connection owner can share selected folders into the Timeline workspace, and an admin activates capture. Those copies are team-visible in Timeline. Teammates do not each need a connection to read the captured evidence there; opening the original note in Granola still depends on their Granola access.',
    },
    {
      question: 'What if a transcript is missing?',
      answer:
        'Granola only exposes notes with generated summaries through its API. If a transcript is missing or restricted, capture contains the summary alone. It stays labelled as generated or edited material, not a verbatim account.',
    },
    {
      question: 'Does deleting a note in Granola remove it from Timeline?',
      answer:
        'No. Removing a folder, disconnecting or changing access in Granola stops or limits future capture but does not erase Timeline’s captured history. Request deletion of captured evidence through support.',
      more: {
        href: '/integrations/granola#manage',
        label: 'Manage capture and retained history',
      },
    },
    {
      question: 'Does this need another meeting bot?',
      answer:
        'No. Granola capture imports existing summaries and available transcripts. It does not join your calls and has no Timeline meeting-bot per-minute charge. AI analysis uses your workspace’s shared allowance.',
      more: {
        href: '/pricing',
        label: 'Usage and pricing',
      },
    },
  ],
  relatedRoutes: [
    '/guides/track-action-items-meetings-slack-email',
    '/guides/decision-log-template',
  ],
  cta: {
    title: 'Start with the next customer conversation.',
    body: 'Connect a relevant Granola folder and the sources that show what happened afterwards.',
    label: 'Start free',
    href: '/sign-up',
  },
};
