import type { MarketingMoreLink } from '@/components/marketing/editorial-more';
import type { MarketingScreenshotCallout } from '@/components/marketing/screenshot-slot';
import type { PublicCanonicalPath } from '@/lib/public-site';

export const USE_CASE_ROUTES = {
  teamDailyLog: '/use-cases/team-daily-log',
  workHistory: '/use-cases/work-history',
  communicationTrail: '/use-cases/communication-trail',
  customerContext: '/use-cases/customer-context',
  taskBoard: '/use-cases/task-board',
  onboarding: '/use-cases/onboarding-and-repeat-questions',
} as const satisfies Record<string, `/use-cases/${string}`>;

export type UseCaseRoute = (typeof USE_CASE_ROUTES)[keyof typeof USE_CASE_ROUTES];
type UseCaseSlug = UseCaseRoute extends `/use-cases/${infer Slug}` ? Slug : never;

interface UseCaseScreenshot {
  file: string;
  alt: string;
  caption: string;
  reshoot: string;
  placement: 'after-subhead' | 'after-how-it-works';
  callouts?: readonly MarketingScreenshotCallout[];
}

interface UseCaseFaq {
  question: string;
  answer: string;
  more?: MarketingMoreLink;
}

interface UseCaseBlock {
  title: string;
  body: string;
}

export interface UseCaseContent {
  slug: UseCaseSlug;
  route: UseCaseRoute;
  navLabel: string;
  cardTitle: string;
  cardBody: string;
  seoTitle: string;
  seoDescription: string;
  eyebrow: string;
  title: string;
  summary: string;
  howItWorks?: readonly string[];
  example: {
    label: string;
    title?: string;
    lines: readonly string[];
  };
  needs?: string;
  whoItsFor?: string;
  problemLine?: string;
  boundary?: string;
  blocks?: readonly UseCaseBlock[];
  faqs: readonly UseCaseFaq[];
  screenshots: readonly UseCaseScreenshot[];
  relatedRoutes: readonly UseCaseRoute[];
}

export const USE_CASES: readonly UseCaseContent[] = [
  {
    slug: 'team-daily-log',
    route: '/use-cases/team-daily-log',
    navLabel: 'Team daily log',
    cardTitle: 'Catch up on the day',
    cardBody: 'A daily update for the workspace, written from what the team said and shipped.',
    seoTitle: 'Team daily log, written from your conversations',
    seoDescription:
      'A daily update for your workspace: who did what, what was decided and what’s blocked, written from what the team said and shipped, with links to supporting sources.',
    eyebrow: 'Use case · Team daily log',
    title: 'Catch up on what changed.',
    summary:
      'Read highlights and follow-ups from captured activity, then ask about a project, customer or time window.',
    howItWorks: [
      'Open Work → Updates to choose a personal briefing, schedule and delivery destination.',
      'Ask what a person worked on in a date range, or what changed for a customer or project. Both draw on captured activity you have permission to see.',
    ],
    example: {
      label: 'Example',
      lines: [
        'MERGED: Migration callback (GitHub · PR #482).',
        'DECIDED: Onboarding copy approved (Slack · #acme-rollout).',
        'BLOCKED: SSO validation before launch (Meeting · launch review).',
      ],
    },
    faqs: [
      {
        question: 'Where does the daily update go?',
        answer:
          'Read your update on Home. You can also use the email or direct-message destinations available in your workspace. A workspace admin manages delivery to shared Slack channels and Telegram chats separately.',
        more: {
          href: '/guides/automate-daily-team-updates-in-slack',
          label: 'Automate daily team updates',
        },
      },
      {
        question: 'Can I see past days?',
        answer: 'Yes. Open Work → Updates for recent updates and their sources.',
      },
    ],
    screenshots: [
      {
        file: '33-digest-dark.png',
        alt: 'Daily workspace update with highlights, status, follow-ups, new tasks and upcoming calendar.',
        caption: 'Highlights, follow-ups and upcoming work, with linked tasks and calendar items.',
        reshoot:
          'To reshoot after citation redesign and seed update. Keep the same screen, URL and framing. Capture from the top of the page.',
        placement: 'after-subhead',
        callouts: [
          {
            label: 'What changed',
            detail: 'Highlights and status are written from that day’s captured work.',
          },
          {
            label: 'Open linked work',
            detail: 'Tasks and calendar items open from the digest.',
          },
        ],
      },
    ],
    relatedRoutes: ['/use-cases/work-history', '/use-cases/communication-trail'],
  },
  {
    slug: 'work-history',
    route: '/use-cases/work-history',
    navLabel: 'Work history',
    cardTitle: 'Catch up on someone’s work',
    cardBody: 'Ask about a person’s captured activity and follow the sources.',
    seoTitle: 'See captured work by person',
    seoDescription:
      'Filter the chronology by person, or ask what someone worked on in a date range. Both use captured activity you can see. Not a timesheet.',
    eyebrow: 'Use case · Work history',
    title: 'See captured work by person.',
    summary:
      'Ask what someone worked on in a date range, or filter Timeline by author to find what they contributed.',
    howItWorks: [
      'Filter Timeline by author to find messages and notes they contributed.',
      'Ask about a person and date range to connect their recorded work with its context. Open the sources in the web app.',
    ],
    example: {
      label: 'Example',
      title: 'What did Priya work on this week?',
      lines: [
        'You: “What did Priya work on this week?”',
        'The Timeline: “Priya merged the migration callback [01]. Onboarding copy was approved [02]. SSO validation is still the launch blocker [03].”',
        '[01] GitHub · PR #482 · [02] Slack · #acme-rollout · [03] Meeting · launch review',
      ],
    },
    boundary:
      'An author filter shows who contributed a record. Ask can also use recorded assignments and mentions. Neither is a complete account of someone’s work or time spent.',
    faqs: [
      {
        question: 'Does this track hours?',
        answer:
          'No. Filters and answers list captured activity you can see. They do not record time spent or billable hours.',
      },
      {
        question: 'Can the team see my private notes?',
        answer: 'Only what visibility rules allow them to see.',
      },
    ],
    screenshots: [
      {
        file: '31-ask-status-dark.png',
        alt: 'Ask answer about recent work, with each claim linked to its source.',
        caption: 'Ask about a person’s captured activity, with each claim linked to its source.',
        reshoot:
          'To reshoot after citation redesign and seed update. Keep the same screen, URL and framing.',
        placement: 'after-subhead',
      },
    ],
    relatedRoutes: ['/use-cases/team-daily-log'],
  },
  {
    slug: 'communication-trail',
    route: '/use-cases/communication-trail',
    navLabel: 'Communication trail',
    cardTitle: 'Find what was agreed',
    cardBody: 'Find what was agreed, by whom and where, across chat, email and calls.',
    seoTitle: 'A communication trail across chat, email and calls',
    seoDescription:
      'Find an agreement across chat, email and calls without retracing every conversation.',
    eyebrow: 'Use case · Communication trail',
    title: 'Find what was agreed.',
    summary: 'Find an agreement across chat, email and calls without retracing every conversation.',
    howItWorks: [
      'Ask in the web app, Slack or Telegram about the agreement and any later change.',
      'Open the web answer to inspect source citations. Chat replies are compact; access follows the identity and conversation where you ask.',
    ],
    example: {
      label: 'Example',
      title: 'What did we promise Acme, and where?',
      lines: [
        'Monday · Customer call: “Let’s plan the training for Thursday.”',
        'Wednesday · Email: “Please move it to Tuesday so the regional team can join.”',
        'Current plan: Tuesday, following the customer’s later request.',
      ],
    },
    faqs: [
      {
        question: 'Can I search Telegram, Slack, and email in one question?',
        answer:
          'Yes, in the web app when the sources are captured and visible to you. Group chat answers have narrower scope. Open the web answer for rich source citations.',
      },
      {
        question: 'Does email count?',
        answer: 'Yes, when it’s forwarded, CC’d or BCC’d to the team address.',
      },
    ],
    screenshots: [
      {
        file: '14-timeline-email-dark.png',
        alt: 'An email on the timeline with a related Telegram message and call transcript beside it.',
        caption: 'One email, with the related Telegram message and call transcript beside it.',
        reshoot:
          'To reshoot after citation redesign and seed update. Keep the same screen, URL and framing.',
        placement: 'after-subhead',
      },
      {
        file: '31-ask-status-dark.png',
        alt: 'Ask answer about what was agreed, with each claim linked to its source.',
        caption: 'What was agreed, with each claim linked to its source.',
        reshoot:
          'To reshoot after citation redesign and seed update. Keep the same screen, URL and framing.',
        placement: 'after-how-it-works',
      },
    ],
    relatedRoutes: ['/use-cases/customer-context'],
  },
  {
    slug: 'customer-context',
    route: '/use-cases/customer-context',
    navLabel: 'Customer context',
    cardTitle: 'Prepare for a customer call',
    cardBody: 'Know what was promised, what changed and what needs a follow-up.',
    seoTitle: 'Prepare for customer calls with the work in context',
    seoDescription:
      'See customer commitments, delivery progress and open follow-ups together before your next call.',
    eyebrow: 'Use case · Customer context',
    title: 'Go into the customer call knowing where work stands.',
    summary:
      'Bring the customer’s requests, your team’s delivery progress and the open commitments into one view.',
    howItWorks: [
      'Capture the customer conversation and the internal delivery work.',
      'Ask “What can I tell Northstar before our next call?” Open the sources or linked tasks for anything you need to discuss.',
    ],
    blocks: [
      {
        title: 'What we promised',
        body: 'The customer’s requirement and the date the team agreed.',
      },
      {
        title: 'What changed',
        body: 'Implementation progress, later requests and remaining blockers.',
      },
      {
        title: 'What happens next',
        body: 'The next owner, follow-up and open question for the call.',
      },
    ],
    boundary:
      'People, company and deal records live in the same work record, so contacts stay current without a separate tool. If those records already live in another system, keep that system as the operational source and check the integration directory for supported access. A selected HubSpot pipeline can sync to a Timeline board.',
    example: {
      label: 'Before the call',
      title: 'What can I tell Northstar?',
      lines: [
        'Promised: a pilot export the customer can validate.',
        'Progress: the implementation is merged; customer validation is still open.',
        'Next: confirm the validation result and agree the broader rollout date.',
      ],
    },
    faqs: [
      {
        question: 'Can changes here update my CRM?',
        answer: 'Deal updates flow from HubSpot into Timeline. Edit the source deal in HubSpot.',
      },
      {
        question: 'Can an internal Slack comment become customer fact?',
        answer:
          'It stays an internal statement. Answers distinguish it from direct customer evidence.',
      },
    ],
    screenshots: [
      {
        file: '22-client-northstar-dark.png',
        alt: 'A client record with open tasks, pending approvals and documents in one place.',
        caption:
          'A client record with its open tasks, pending approvals and documents in one place.',
        reshoot:
          'To reshoot after citation redesign and seed update. Keep the same screen, URL and framing.',
        placement: 'after-subhead',
      },
    ],
    relatedRoutes: ['/use-cases/communication-trail', '/use-cases/task-board'],
  },
  {
    slug: 'task-board',
    route: '/use-cases/task-board',
    navLabel: 'Task board',
    cardTitle: 'Follow through on commitments',
    cardBody: 'Keep tasks connected to the conversations that change them.',
    seoTitle: 'Task boards that keep up with the conversation',
    seoDescription:
      'A first report can suggest a task. Later evidence can suggest an owner, planned date or status change. Kanban and list views included.',
    eyebrow: 'Use case · Task board',
    title: 'Keep tasks connected to the conversation.',
    summary:
      'A reported problem becomes a task. Later messages can update the owner, date or status, with the source kept in its history.',
    howItWorks: [
      'Eligible routine changes apply under workspace policy and appear in history. Changes that need a decision wait in Approvals.',
      'Kanban and list views use the same records. GitHub, Linear and Monday.com activity can sync in alongside them.',
    ],
    example: {
      label: 'Example',
      lines: [
        'Meeting: “Mika will send the pilot export on Thursday.”',
        'Customer email: “Friday works better for us.”',
        'The task keeps the revised plan and the sources explaining the change.',
      ],
    },
    faqs: [
      {
        question: 'Is this another task tool to maintain?',
        answer:
          'Boards organize the same tasks you can inspect individually or ask about. Use the view that suits the work.',
      },
      {
        question: 'Does it replace Jira or Linear?',
        answer: 'No. Linear syncs selected sources. Native Jira capture is planned.',
      },
    ],
    screenshots: [
      {
        file: '25-tasks-dark.png',
        alt: 'Tasks by status, with owners, due dates and pending task proposals.',
        caption:
          'Tasks by status, with owners, due dates and the task proposals waiting for approval.',
        reshoot:
          'To reshoot after citation redesign and seed update. Keep the same screen, URL and framing. Recapture after a current demo seed so due dates match relative seed days.',
        placement: 'after-subhead',
      },
      {
        file: '24-task-northstar-dark.png',
        alt: 'A task record with evidence and facts explaining why it is blocked.',
        caption:
          'Each task keeps its evidence and facts, so you can see why it’s blocked and where that came from.',
        reshoot:
          'To reshoot after citation redesign and seed update. Keep the same screen, URL and framing.',
        placement: 'after-how-it-works',
      },
    ],
    relatedRoutes: ['/use-cases/customer-context'],
  },
  {
    slug: 'onboarding-and-repeat-questions',
    route: '/use-cases/onboarding-and-repeat-questions',
    navLabel: 'Picking up work',
    cardTitle: 'Take over a project',
    cardBody: 'Get the current state, reasons and next steps when you join ongoing work.',
    seoTitle: 'Pick up work with its context',
    seoDescription:
      'Prepare a handover with the current project state, decisions, customer commitments and open work.',
    eyebrow: 'Use case · Picking up work',
    title: 'Pick up work with its context.',
    summary:
      'Recover the decision, open questions and next step when taking over work, with links to the original sources.',
    howItWorks: [
      'Ask in Telegram, Slack or the web app.',
      'Request a handoff brief for a new owner: decisions, current state, blockers and commitments.',
    ],
    whoItsFor:
      'Frontline staff on Telegram, client teams at agencies and consultancies, and anyone joining a project mid-flight.',
    example: {
      label: 'Project handover',
      title: 'What do I need to continue the customer pilot?',
      lines: [
        'Current state: pilot available to the test group.',
        'Decision: expand access after the customer’s validation.',
        'Open work: confirm validation results and send the customer update.',
      ],
    },
    faqs: [
      {
        question: 'Can new people see private context?',
        answer: 'Only what visibility rules allow them to see.',
      },
      {
        question: 'Where can I find a handover checklist?',
        answer:
          'Use the project handover guide to check the current state, decisions, open work, access and customer commitments.',
        more: {
          href: '/guides/software-project-handover-checklist-template',
          label: 'Project handover checklist',
        },
      },
    ],
    screenshots: [
      {
        file: '32-ask-handoff-dark.png',
        alt: 'A handoff brief in Ask, with account, current state, commitments and open gaps cited.',
        caption: 'Account, current state, commitments and open gaps, each with its source.',
        reshoot:
          'To reshoot after citation redesign and seed update. Keep the same screen, URL and framing.',
        placement: 'after-subhead',
      },
      {
        file: '35b-meeting-northstar-dark.png',
        alt: 'A captured handoff call with its transcript on the record.',
        caption: 'The handoff call is on the record too, with its transcript.',
        reshoot:
          'To reshoot after citation redesign and seed update. Keep the same screen, URL and framing.',
        placement: 'after-how-it-works',
      },
    ],
    relatedRoutes: ['/use-cases/communication-trail'],
    blocks: [
      {
        title: 'For a client handoff',
        body: 'Include the agreed scope, delivered work, acceptance criteria and next customer contact. The incoming owner should verify access and deployment state.',
      },
    ],
  },
];

export const USE_CASE_HUB = {
  route: '/use-cases' as const satisfies PublicCanonicalPath,
  seoTitle: 'Use cases',
  seoDescription:
    'Turn connected sources into a work record, daily updates, customer context and task boards. See how teams keep up with work in The Timeline.',
  title: 'Keep up with the work that matters.',
  summary:
    'The Timeline turns context from your tools and sources into a connected work record. Here’s what teams do with it.',
  directoryHeading: 'What do you need to move forward?',
  directoryBody: 'Start with the job. Each view keeps the evidence connected.',
} as const;

export const USE_CASE_PROCESS_HEADINGS = {
  'team-daily-log': 'Keep the team in the loop.',
  'work-history': 'Filter the record or ask by person.',
  'communication-trail': 'Follow the agreement back to its source.',
  'customer-context': 'Keep the relationship in context.',
  'task-board': 'From commitment to next step.',
  'onboarding-and-repeat-questions': 'Give the next person a head start.',
} as const satisfies Record<UseCaseSlug, string>;

export const USE_CASE_JOB_OUTCOMES = {
  'communication-trail': 'Find the promise. See where it was made.',
  'customer-context': 'Keep the customer context together.',
  'task-board': 'Follow a commitment through to completion.',
  'team-daily-log': 'See what moved, and what needs attention.',
  'work-history': 'Filter the record or ask by person.',
  'onboarding-and-repeat-questions': 'Give the next person a running start.',
} as const satisfies Record<UseCaseSlug, string>;

export const USE_CASE_JOB_GROUPS = [
  {
    title: 'Understand what happened',
    slugs: ['team-daily-log', 'work-history', 'communication-trail'],
  },
  { title: 'Keep work moving', slugs: ['customer-context', 'task-board'] },
  { title: 'Share the context', slugs: ['onboarding-and-repeat-questions'] },
] as const satisfies readonly { title: string; slugs: readonly UseCaseSlug[] }[];

export const USE_CASE_CANONICAL_ROUTES = USE_CASES.map((useCase) => useCase.route);

export function findUseCase(slug: string): UseCaseContent | undefined {
  return USE_CASES.find((useCase) => useCase.slug === slug);
}

export function findUseCaseByRoute(route: UseCaseRoute): UseCaseContent {
  const useCase = USE_CASES.find((candidate) => candidate.route === route);
  if (!useCase) throw new Error(`Missing use-case content for ${route}`);
  return useCase;
}
