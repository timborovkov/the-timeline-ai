export const WORK_VIEWS = [
  {
    title: 'Task boards',
    href: '/use-cases/product-and-engineering',
    body: 'See what’s open and follow tasks back to the work behind them.',
  },
  {
    title: 'Customer context',
    href: '/use-cases/consultancies-and-agencies',
    body: 'See customer commitments, delivery progress and open follow-ups together.',
  },
  {
    title: 'Calendar',
    href: '/help/work',
    body: 'See dated tasks and upcoming work in one place.',
  },
  {
    title: 'Files',
    href: '/help/documents',
    body: 'Find captured files and search supported documents.',
  },
] as const;

export const FEATURE_GROUPS = [
  {
    title: 'Keep up with the work',
    items: [
      {
        title: 'Timeline',
        href: '/how-it-works',
        body: 'Browse captured activity in order, with its source and time attached.',
      },
      {
        title: 'Questions with sources',
        href: '/product-tour',
        body: 'Ask what changed or what needs attention and check the evidence behind the answer.',
      },
      {
        title: 'Records that stay current',
        href: '/help/work',
        body: 'Eligible routine changes apply under workspace policy. Open the history for applied changes and Approvals for decisions.',
      },
      {
        title: 'Daily updates',
        href: '/use-cases/founders',
        body: 'Review highlights and follow-ups from the activity you can see.',
      },
    ],
  },
  {
    title: 'Open a view when you need it',
    items: WORK_VIEWS,
  },
  {
    title: 'Connect more of the work',
    items: [
      {
        title: 'Linked records',
        href: '/help/objects',
        body: 'Follow relationships between tasks, projects, people and source activity.',
      },
      {
        title: 'AI agents',
        href: '/agents',
        body: 'Let connected agents read permitted context and leave attributed progress notes.',
      },
      {
        title: 'Optional meeting capture',
        href: '/integrations#meeting-capture',
        body: 'Connect Granola for selected meeting summaries and transcripts, invite Timeline’s meeting bot to a supported call, or upload existing notes.',
      },
    ],
  },
] as const;
