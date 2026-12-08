import type { PublicCanonicalPath } from '@/lib/public-site';

export const PRODUCT_TOUR = {
  route: '/product-tour' as const satisfies PublicCanonicalPath,
  seoTitle: 'Product tour: shared work memory in practice',
  seoDescription:
    'See how internal activity becomes connected records, history and cited answers your team and agents can use. Inspect the sources and review proposed changes.',
  eyebrow: 'Product tour',
  title: 'See the work behind the next task.',
  summary:
    'Follow selected internal activity into shared memory: source history, connected records, reviewed changes and answers that help the next person or agent continue.',
  closingTitle: 'Try a decision your team keeps explaining.',
  closingBody:
    'Start with a project note or document containing a decision you can verify. After processing, ask why it was made and inspect the source. Connect the relevant internal channel or tool to keep adding context.',
  steps: [
    {
      index: '01',
      headline: 'Connect where the work happens.',
      caption:
        'Link Telegram and Slack, forward email, and sync GitHub, Linear, Google Drive, Monday.com and Sentry.',
      file: '18-sources-light.png',
      alt: 'Sources page showing Telegram, Slack, email and synced tools connected to a workspace.',
      reshoot: undefined,
      mobileFile: '55-sources-mobile.png',
    },
    {
      index: '02',
      headline: 'Keep the source history together.',
      caption:
        'Messages, notes, documents and code activity in order, each with who said it, where and when.',
      file: '11-timeline-dark.png',
      alt: 'Timeline chronology of messages, notes, documents and code activity.',
      reshoot: undefined,
      mobileFile: '53-timeline-mobile.png',
    },
    {
      index: '03',
      headline: 'Voice memos and calls count too.',
      caption:
        'A Telegram voice memo arrives with its transcript and the original audio, linked to its source.',
      file: '17-timeline-voice-dark.png',
      alt: 'Timeline event for a Telegram voice memo with transcript and original audio.',
      reshoot: undefined,
      mobileFile: undefined,
    },
    {
      index: '04',
      headline: 'Open the state and history of the project.',
      caption:
        'A project’s status, blocker and review date, written from the evidence and linked back to it.',
      file: '23-project-northstar-dark.png',
      alt: 'Project Northstar record with status, blocker and review date.',
      reshoot: undefined,
      mobileFile: '56-project-northstar-mobile.png',
    },
    {
      index: '05',
      headline: 'Follow the related work.',
      caption:
        'A client record gathers its open tasks, pending approvals, documents and related evidence.',
      file: '22-client-northstar-dark.png',
      alt: 'Client record gathering open tasks, pending approvals, documents and related evidence.',
      reshoot: undefined,
      mobileFile: undefined,
    },
    {
      index: '06',
      headline: 'Lasting record changes wait for your approval.',
      caption:
        'Proposed tasks, dates and record changes wait in a queue, each with why it was suggested and its source. Captured evidence still lands on the timeline automatically.',
      file: '29-approvals-dark.png',
      alt: 'Approvals queue of proposed tasks, dates and record changes.',
      reshoot: undefined,
      mobileFile: '57-approvals-mobile.png',
    },
    {
      index: '07',
      headline: 'A daily update for the workspace.',
      caption:
        'Highlights, status, follow-ups, new tasks and upcoming calendar, written once a day from the record.',
      file: '33-digest-dark.png',
      alt: 'Daily workspace update with highlights, status, follow-ups, new tasks and calendar.',
      reshoot: undefined,
      mobileFile: undefined,
    },
    {
      index: '08',
      headline: 'Retrieve the context for the next task.',
      caption:
        'Ask for a handoff, then inspect the sources behind the decision, progress and open questions. Connected agents can retrieve the permitted context too.',
      file: '32-ask-handoff-dark.png',
      alt: 'Ask handoff brief with every line cited to its source.',
      reshoot: undefined,
      mobileFile: '54-ask-recap-mobile.png',
    },
  ],
} as const;
