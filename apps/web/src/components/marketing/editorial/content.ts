import { GRANOLA_GUIDE } from '@/components/marketing/editorial/granola-guide';
import { SEO_GUIDES } from '@/components/marketing/editorial/seo-guides';
import { WORKFLOW_GUIDES } from '@/components/marketing/editorial/workflow-guides';
import type { MarketingMore } from '@/components/marketing/editorial-more';
import type { MarketingScreenshotSlot } from '@/components/marketing/screenshot-slot';
import type { PublicDocumentDates, PublicSocialCardContent } from '@/lib/public-site/types';

export const EDITORIAL_PUBLICATION_NAME = 'How Timeline works';

export const GUIDES_ROUTE = '/guides' as const;

export const HOW_IT_WORKS_ROUTE = '/how-it-works' as const;

export const HOW_IT_WORKS_FLOW_SHOT = {
  file: '11-timeline-dark.png',
  alt: 'The Timeline chronology with messages, notes, documents and code activity in order.',
  caption:
    'Selected conversations, email, calls and synced tools land on one chronology, each with who said it, where and when.',
} as const satisfies MarketingScreenshotSlot;

export const HOW_IT_WORKS_SCREENSHOTS = [HOW_IT_WORKS_FLOW_SHOT] as const;

export const NATIVE_EDITORIAL_PROVIDERS = [
  'Granola',
  'GitHub',
  'Linear',
  'Google Drive',
  'Monday.com',
  'Slack',
  'Sentry',
] as const;

export const GUIDE_ROUTES = {
  granolaTeamContext: '/guides/granola-meeting-notes-with-slack-email-and-project-updates',
  slackAndDrive: '/guides/search-slack-and-google-drive-together',
  weeklyEngineeringUpdates: '/guides/weekly-engineering-updates-from-slack-linear-and-github',
  sentryReleaseIncidents: '/guides/connect-sentry-incidents-to-releases-discussions-and-fixes',
  dailyUpdates: '/guides/automate-daily-team-updates-in-slack',
  actionItems: '/guides/track-action-items-meetings-slack-email',
  projectHandover: '/guides/software-project-handover-checklist-template',
  slackSummaries: '/guides/summarize-slack-channels',
  decisionLog: '/guides/decision-log-template',
  telegramSummaryBot: '/guides/telegram-summary-bot-for-work-groups',
  telegramVsSlack: '/guides/telegram-vs-slack-for-work',
  companyBrain: '/guides/what-is-a-company-brain',
  claudeCodeMemory: '/guides/shared-team-memory-for-claude-code',
} as const;

export type GuideRoute = (typeof GUIDE_ROUTES)[keyof typeof GUIDE_ROUTES];
type GuideSlug = GuideRoute extends `/guides/${infer Slug}` ? Slug : never;
export const EDITORIAL_CAPTURE_SURFACES = ['Telegram'] as const;
type EditorialCaptureSurface = (typeof EDITORIAL_CAPTURE_SURFACES)[number];
type EditorialGuideSource = NativeEditorialProvider | EditorialCaptureSurface;
type EditorialSource =
  EditorialGuideSource | 'Email' | 'Meetings' | 'Documents' | 'Notion' | 'HubSpot';

type NativeEditorialProvider = (typeof NATIVE_EDITORIAL_PROVIDERS)[number];

interface EditorialSourceBoundary {
  provider: EditorialSource;
  role: string;
  includes: string;
  boundary: string;
  more?: MarketingMore;
}

interface EditorialWorkflowStep {
  index: string;
  title: string;
  body: string;
  output: string;
  more?: MarketingMore;
}

interface EditorialDiagramSource {
  provider: EditorialSource;
  stamp: string;
  signal: string;
}

export interface EditorialDiagram {
  label: string;
  query: string;
  sources: readonly EditorialDiagramSource[];
  chronology: readonly string[];
  answerTitle: string;
  answerBody: string;
  citations: readonly string[];
}

interface EditorialFaq {
  question: string;
  answer: string;
  more?: MarketingMore;
}

export interface EditorialComparison {
  title: string;
  intro: string;
  columns: readonly string[];
  rows: readonly {
    feature: string;
    cells: readonly string[];
  }[];
}

export interface EditorialFieldGuide {
  heading: string;
  intro: string;
  items: readonly { label: string; body: string }[];
}

export interface EditorialExampleTable {
  heading: string;
  intro: string;
  caption: string;
  columns: readonly string[];
  rows: readonly (readonly string[])[];
}

export interface EditorialGuide {
  slug: GuideSlug;
  route: GuideRoute;
  title: string;
  /** Search <title> when it should keep a query phrase the on-page H1 does not repeat. */
  seoTitle?: string;
  shortTitle: string;
  /** Overrides the shared guide review dates when a guide was last reviewed separately. */
  dates?: PublicDocumentDates;
  /** Featured artwork for the guide's Open Graph card. */
  socialCard?: PublicSocialCardContent;
  summary: string;
  machineSummary: string;
  topics: readonly string[];
  nativeConnectors: readonly EditorialGuideSource[];
  answer: {
    title: string;
    body: string;
    checklist: readonly string[];
  };
  context: readonly string[];
  contextHeading: string;
  fields?: EditorialFieldGuide;
  exampleTable?: EditorialExampleTable;
  comparison?: EditorialComparison;
  workflowHeading: string;
  workflowIntro: string;
  workflow: readonly EditorialWorkflowStep[];
  diagram: EditorialDiagram;
  boundaries: readonly EditorialSourceBoundary[];
  limitations: readonly string[];
  faqs: readonly EditorialFaq[];
  relatedRoutes: readonly GuideRoute[];
  screenshots?: readonly MarketingScreenshotSlot[];
  illustration?: {
    kind: 'telegram-group';
    title: string;
    caption: string;
    messages: readonly {
      from: string;
      role: 'member' | 'bot';
      text: string;
    }[];
  };
  cta: {
    title: string;
    body: string;
    label: string;
    href: '/sign-up';
  };
  ctaSourceIntent?: 'slack' | 'telegram';
}

export const GUIDE_SOURCE_SECTION_TITLE = 'What each source contributes' as const;

export const GUIDE_SOURCE_SECTION_INTRO =
  'Each card names one source’s job, the evidence it adds, and the limit on what that evidence can prove.';

export function guideHasSourceCards(guide: Pick<EditorialGuide, 'boundaries'>): boolean {
  return guide.boundaries.length > 1;
}

export const EDITORIAL_GUIDES: readonly EditorialGuide[] = [
  {
    slug: 'search-slack-and-google-drive-together',
    route: '/guides/search-slack-and-google-drive-together',
    title: 'Recover the decision behind a project document',
    shortTitle: 'Search Slack and Drive together',
    socialCard: {
      id: 'slack-google-drive',
      label: 'Decision context',
      alt: 'Guide preview showing Slack threads and Drive documents feeding a cited answer.',
      steps: ['Slack threads', 'Drive documents', 'One cited answer'],
      markers: ['CHAT', 'DOC', 'ASK'],
    },
    summary:
      'Use captured Slack discussions and supported Drive changes to recover the team’s decision, its reason and what changed later.',
    machineSummary:
      'Use captured Slack discussions and supported Drive changes to recover the team’s decision, its reason and what changed later.',
    topics: ['cross-tool search', 'Slack search', 'Google Drive search', 'cited answers'],
    nativeConnectors: ['Slack', 'Google Drive'],
    answer: {
      title: 'The document and the discussion belong together',
      body: 'A project brief says one thing; a later Slack discussion changes the plan. Finding either source alone may leave you with only half the answer.',
      checklist: [],
    },
    context: [
      'A project brief says one thing; a later Slack discussion changes the plan. Finding either source alone may leave you with only half the answer.',
      'The Timeline answers from the selected sources it has captured. Search the original apps for material outside that coverage.',
    ],
    contextHeading: 'The document and the discussion belong together',
    workflowHeading: 'Try it with your team',
    workflowIntro: '',
    workflow: [
      {
        index: '01',
        title: 'Connect the relevant sources',
        body: 'Activate the Slack channel and select the supported Drive source. Drive captures changes from its connection cursor, rather than importing an entire archive.',
        output: '',
      },
      {
        index: '02',
        title: 'Check the first capture',
        body: 'Confirm a new Slack message appears. Drive’s first observation of a file establishes a baseline without an event; subsequent meaningful edits can appear as captured changes.',
        output: '',
      },
      {
        index: '03',
        title: 'Ask what changed',
        body: 'Ask “Why did the project brief change, and what is still open?” Open the cited message or captured document in the web app when you need the detail.',
        output: '',
      },
    ],
    diagram: {
      label: 'Acme rollout query',
      query: 'What changed in the Acme rollout plan, and what is still undecided?',
      sources: [
        {
          provider: 'Slack',
          stamp: 'Mon / 09:14',
          signal: 'Maya Chen approves the onboarding copy in #acme-rollout.',
        },
        {
          provider: 'Google Drive',
          stamp: 'Tue / 15:40',
          signal: 'The migration checklist records Friday’s review and Priya Shah as owner.',
        },
        {
          provider: 'Slack',
          stamp: 'Wed / 11:05',
          signal: 'The rollout thread says pricing language is still open.',
        },
      ],
      chronology: ['Copy approved', 'Review assigned', 'Open pricing question'],
      answerTitle: 'The review date and owner are set; pricing is still unresolved.',
      answerBody:
        'The migration review is due Friday with Priya Shah as owner. The latest Acme rollout discussion still leaves pricing language open.',
      citations: ['01', '02', '03'],
    },
    boundaries: [],
    limitations: [
      'Drive capture selects relevant changes; it does not import every file or preserve every historical version.',
    ],
    faqs: [
      {
        question: 'Does this replace Slack or Drive search?',
        answer:
          'Use the original tools to find material they hold. Timeline is useful when the answer connects captured work across them.',
      },
      {
        question: 'Can I retrieve every earlier document version?',
        answer:
          'No. Drive capture retains the latest extracted text with change history and hashes; it is not a complete archive of previous document contents.',
      },
    ],
    relatedRoutes: [
      '/guides/weekly-engineering-updates-from-slack-linear-and-github',
      '/guides/summarize-slack-channels',
    ],
    screenshots: [
      {
        file: '12-timeline-slack-dark.png',
        alt: 'Timeline filtered to Slack captures from selected channels.',
        caption:
          'Selected Slack conversation lands on the chronology first. Drive files join the same record when the connector captures them; the answer cites each source instead of blending them.',
      },
    ],
    cta: {
      title: 'Try it on one internal decision.',
      body: 'Connect a relevant channel and supported Drive source. Check that the needed changes are captured; upload an existing reference directly when it is missing. Ask why the decision changed and inspect the sources.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'slack',
  },
  {
    slug: 'weekly-engineering-updates-from-slack-linear-and-github',
    route: '/guides/weekly-engineering-updates-from-slack-linear-and-github',
    title: 'Write an engineering update from the work itself',
    shortTitle: 'Build engineering updates',
    summary:
      'Bring internal discussion, issue movement and implementation evidence together to explain progress, blockers and the next step.',
    machineSummary:
      'Bring internal discussion, issue movement and implementation evidence together to explain progress, blockers and the next step.',
    topics: ['project update', 'engineering status', 'project reporting', 'delivery evidence'],
    nativeConnectors: ['Slack', 'Linear', 'GitHub'],
    answer: {
      title: 'A merge and a release are different milestones',
      body: 'Linear can show an issue as done while the rollout is still waiting on customer validation. A useful update explains both without listing every comment and commit.',
      checklist: [],
    },
    context: [
      'Linear can show an issue as done while the rollout is still waiting on customer validation. A useful update explains both without listing every comment and commit.',
    ],
    contextHeading: 'A merge and a release are different milestones',
    workflowHeading: 'Try it with your team',
    workflowIntro: '',
    workflow: [
      {
        index: '01',
        title: 'Connect delivery sources',
        body: 'Select the Linear team, GitHub repository and Slack channel for the project.',
        output: '',
      },
      {
        index: '02',
        title: 'Ask for the week',
        body: 'Ask “What changed on the rollout from Monday through Friday? Include progress, blockers and next steps.” Use explicit dates when comparing weeks.',
        output: '',
      },
      {
        index: '03',
        title: 'Share the useful account',
        body: 'Keep the distinction between merged, released and still waiting. Open source links for details that affect the next decision.',
        output: '',
        more: {
          href: '/help/updates',
          label: 'Schedule updates',
        },
      },
    ],
    diagram: {
      label: 'Acme rollout compilation',
      query: 'What changed in the Acme rollout from Monday through Friday?',
      sources: [
        {
          provider: 'Linear',
          stamp: 'Tue / 10:20',
          signal: 'ENG-241 moves to urgent while backfill validation continues.',
        },
        {
          provider: 'GitHub',
          stamp: 'Wed / 14:35',
          signal: 'PR #482 merges and CI #1602 passes.',
        },
        {
          provider: 'Slack',
          stamp: 'Thu / 16:10',
          signal: 'The broad rollout remains held for Friday’s backfill review.',
        },
      ],
      chronology: ['Blocker escalated', 'Code merged', 'Rollout held'],
      answerTitle: 'Implementation merged; the rollout is still waiting on backfill.',
      answerBody:
        'PR #482 merged with passing checks, but ENG-241 still needs another backfill validation run before Friday’s review. The evidence supports implementation completion, not broad-release readiness.',
      citations: ['01', '02', '03'],
    },
    boundaries: [],
    limitations: [],
    faqs: [
      {
        question: 'Can I schedule an update?',
        answer:
          'Personal updates support schedules and the destinations available in your workspace. Shared channel delivery is managed separately by an admin. See updates help.',
      },
      {
        question: 'Does an update prove everything shipped?',
        answer:
          'No. The record may show a merge, an issue state or a release. Those are different events; delivery needs supporting evidence.',
      },
    ],
    relatedRoutes: [
      '/guides/automate-daily-team-updates-in-slack',
      '/guides/software-project-handover-checklist-template',
    ],
    screenshots: [
      {
        file: '11-timeline-dark.png',
        alt: 'Work record mixing GitHub pull-request activity with Slack and Telegram conversation.',
        caption:
          'GitHub pull requests sit alongside the conversations that explain the work. A merged pull request does not confirm deployment.',
      },
    ],
    cta: {
      title: 'Ask what changed on one project.',
      body: 'Capture the relevant internal discussion and delivery activity, ask about a specific date range, then check the sources behind the next action.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'slack',
  },
  {
    slug: 'connect-sentry-incidents-to-releases-discussions-and-fixes',
    route: '/guides/connect-sentry-incidents-to-releases-discussions-and-fixes',
    title: 'Keep the incident, response and follow-up connected',
    shortTitle: 'Connect incidents to releases and fixes',
    summary:
      'Recover the internal response to an incident from selected Sentry, GitHub and Slack activity, with decisions and remaining checks tied to sources.',
    machineSummary:
      'Recover the internal response to an incident from selected Sentry, GitHub and Slack activity, with decisions and remaining checks tied to sources.',
    topics: ['incident timeline', 'Sentry release', 'root cause evidence', 'post-incident review'],
    nativeConnectors: ['Sentry', 'GitHub', 'Slack'],
    answer: {
      title: 'Separate the suspected cause from the recovery',
      body: 'An issue appearing after a release is a lead, not proof of cause. The response discussion and later incident state help explain what the team tried and what it observed.',
      checklist: [],
    },
    context: [
      'An issue appearing after a release is a lead, not proof of cause. The response discussion and later incident state help explain what the team tried and what it observed.',
    ],
    contextHeading: 'Separate the suspected cause from the recovery',
    workflowHeading: 'Try it with your team',
    workflowIntro: '',
    workflow: [
      {
        index: '01',
        title: 'Connect the incident sources',
        body: 'Select the Sentry project, GitHub repository and response channel. Capture supported activity before expecting a joined account.',
        output: '',
      },
      {
        index: '02',
        title: 'Ask for the incident history',
        body: 'Ask what changed before the issue appeared, what responders did, and what evidence supports recovery.',
        output: '',
      },
      {
        index: '03',
        title: 'Carry the follow-up forward',
        body: 'Keep the remaining investigation or prevention work with its owner. A resolved Sentry state does not prove that every affected customer has recovered.',
        output: '',
      },
    ],
    diagram: {
      label: 'Acme incident reconstruction',
      query: 'What changed before ACME-913 appeared, and what evidence confirms the fix?',
      sources: [
        {
          provider: 'GitHub',
          stamp: '14:05',
          signal: 'Release v2.8.0 containing the new importer is published.',
        },
        {
          provider: 'Sentry',
          stamp: '14:22',
          signal: 'ACME-913 enters an active issue state after the release.',
        },
        {
          provider: 'Slack',
          stamp: '14:47',
          signal: 'Responders reproduce the callback failure and choose a rollback.',
        },
        {
          provider: 'Sentry',
          stamp: '15:31',
          signal: 'ACME-913 is observed as resolved after the rollback window.',
        },
      ],
      chronology: ['Release', 'Detection', 'Rollback decision', 'Resolution'],
      answerTitle: 'The release is correlated; the rollback strengthens the case.',
      answerBody:
        'ACME-913 appeared after v2.8.0 and was observed as resolved after the rollback window. That sequence supports a likely connection, but the final account still needs code-level evidence before calling the release the confirmed cause.',
      citations: ['01', '02', '03', '04'],
    },
    boundaries: [],
    limitations: [
      'Captured timestamps describe what was recorded or observed; polling can lag the underlying incident.',
    ],
    faqs: [
      {
        question: 'Can Timeline identify the root cause?',
        answer:
          'It can connect captured evidence and describe the team’s findings. Timing alone cannot establish causation; the investigation still needs supporting evidence.',
      },
      {
        question: 'Is this a live incident monitor?',
        answer:
          'No. Sentry capture uses signed webhooks with scheduled recovery. Keep Sentry and your monitoring tools for detection and incident operations.',
      },
    ],
    relatedRoutes: ['/guides/weekly-engineering-updates-from-slack-linear-and-github'],
    screenshots: [
      {
        file: '11-timeline-dark.png',
        alt: 'The Timeline chronology with messages, notes, documents and code activity in order.',
        caption:
          'Detection, delivery, and the response thread sit on one chronology, so an incident account can cite each source instead of flattening them into a single narrative.',
      },
    ],
    cta: {
      title: 'Keep the context for the next investigation.',
      body: 'Use one captured incident and its response discussion. Ask what happened, what the team tried and what still needs checking.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'slack',
  },
  GRANOLA_GUIDE,
  ...WORKFLOW_GUIDES,
  ...SEO_GUIDES,
];

export function findEditorialGuide(slug: string): EditorialGuide | undefined {
  return EDITORIAL_GUIDES.find((guide) => guide.slug === slug);
}

export function findEditorialGuideByRoute(route: GuideRoute): EditorialGuide {
  const guide = EDITORIAL_GUIDES.find((candidate) => candidate.route === route);
  if (!guide) throw new Error(`Editorial guide not found for route: ${route}`);
  return guide;
}

export const EDITORIAL_MACHINE_SUMMARIES = [
  {
    route: HOW_IT_WORKS_ROUTE,
    title: EDITORIAL_PUBLICATION_NAME,
    kind: 'how-it-works',
    summary:
      'A practical explanation of how Timeline turns selected source records into chronology and cited answers, with practical cross-tool walkthroughs.',
    topics: ['operational memory', 'evidence', 'cited answers', 'cross-tool workflows'],
  },
  {
    route: GUIDES_ROUTE,
    title: 'Guides',
    kind: 'guide-index',
    summary:
      'Practical guides for daily updates, action items, project handovers, Slack recaps, Telegram work-group capture, decision logs, company brain, shared agent memory, engineering reports and incident reviews.',
    topics: ['guides', 'cited answers', 'cross-tool workflows'],
  },
  ...EDITORIAL_GUIDES.map((guide) => ({
    route: guide.route,
    title: guide.title,
    kind: 'walkthrough',
    summary: guide.machineSummary,
    topics: [...guide.topics],
    nativeConnectors: [...guide.nativeConnectors],
  })),
] as const;

export const EDITORIAL_CANONICAL_ROUTES = EDITORIAL_MACHINE_SUMMARIES.map((entry) => entry.route);

/** Shared visible FAQ, structured data, and machine-readable explanation. */
export const EVIDENCE_FRESHNESS_FAQS = [
  {
    question: 'What happens when sources disagree?',
    answer:
      'The Timeline can surface disagreements in retrieved or linked evidence with citations. It distinguishes the current record from proposed changes awaiting review. Search is bounded: it does not guarantee detection of every contradiction.',
  },
  {
    question: 'Does the newest message always win?',
    answer:
      'No. Search balances relevance and freshness across conversations, email, meetings, integrations and documents. A recent Telegram correction can help explain an older email, but dates alone do not establish truth. Undated uploads and website observations receive a smaller freshness boost.',
  },
  {
    question: 'Can new evidence change an existing record?',
    answer:
      'Yes. Newer explicit evidence can update an earlier manually set default when the workspace policy and field rules allow it. Replaying older activity does not roll back the current record. Applied changes remain visible in history.',
  },
  {
    question: 'Do pending changes affect the accepted record?',
    answer:
      'No. Answers can mention a pending proposal, clearly labelled as pending, while showing the current record. Approval-backed changes take effect only after acceptance; existing provider-owned field rules still apply.',
  },
] as const;
