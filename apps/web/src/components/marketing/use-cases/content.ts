import type { MarketingMoreLink } from '@/components/marketing/editorial-more';
import type { MarketingScreenshotCallout } from '@/components/marketing/screenshot-slot';
import type { PublicCanonicalPath } from '@/lib/public-site';

export const USE_CASE_ROUTES = {
  founders: '/use-cases/founders',
  consultancies: '/use-cases/consultancies-and-agencies',
  auditAndOps: '/use-cases/audit-and-ops-firms',
  productAndEngineering: '/use-cases/product-and-engineering',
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
    slug: 'founders',
    route: '/use-cases/founders',
    navLabel: 'Founders',
    cardTitle: 'Founders and early-stage teams',
    cardBody:
      'Know where the pilot, the hire or the launch stands without chasing the team for an update.',
    seoTitle: 'The Timeline for founders and early-stage teams',
    seoDescription:
      'Know where the pilot stands without chasing the team. Status comes from the calls, chat and email where the work moved, with a source behind every line.',
    eyebrow: 'For founders and early-stage teams',
    title: 'Where does the pilot stand?',
    summary:
      'Your team moves faster than its ticket board. The real status is in the customer call, the Slack thread and the email that moved the date. Ask, and get the current answer with its sources.',
    problemLine: 'Nobody updated the board after Tuesday’s call. The plan still changed.',
    howItWorks: [
      'Connect the places the work already happens: Slack or Telegram, the team email address, meeting notes and the tools you already use.',
      'Ask what changed for the pilot this week, or read the daily update. Each line links to the call, message or email it came from, and only draws on activity you have permission to see.',
    ],
    blocks: [
      {
        title: 'Read the daily update',
        body: 'Highlights, decisions and blockers, written from what the team said and shipped that day.',
      },
      {
        title: 'Ask about one thing',
        body: 'The pilot, a hire, a launch. The answer gives the current state and the sources behind it, so you can check before you act on it.',
      },
      {
        title: 'Keep the board honest',
        body: 'When you do keep tasks, later conversation can propose a new owner, date or status. Changes that need a decision wait for your review.',
      },
    ],
    boundary:
      'Updates and answers use captured activity you can see. They do not record hours or provide a complete account of someone’s work.',
    example: {
      label: 'Example',
      title: 'Where does the pilot stand?',
      lines: [
        'Monday · Pilot call: the customer asks for field mapping before the wider rollout.',
        'Wednesday · Slack: the team keeps the CSV import until the mapping is checked.',
        'Thursday · Email: the customer moves the review to next Tuesday.',
        'Current status: pilot on CSV import, field mapping open, review next Tuesday.',
      ],
    },
    faqs: [
      {
        question: 'Do I need a ticket board first?',
        answer:
          'No. You can start by asking questions and reading the daily update. Tasks and boards are there when you want them, and later conversation can propose updates to them.',
      },
      {
        question: 'Is this a developer tool?',
        answer:
          'No. It starts from calls, chat and email. GitHub or Linear activity can sit alongside the conversation, but you don’t need either to start.',
      },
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
        question: 'How do I schedule a daily update?',
        answer:
          'Choose a personal briefing and its delivery schedule in Work → Updates. Shared Slack or Telegram delivery is managed separately by a workspace admin.',
        more: { href: '/help/updates', label: 'Set up daily updates' },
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
            detail: 'Tasks and calendar items open from the update.',
          },
        ],
      },
    ],
    relatedRoutes: ['/use-cases/consultancies-and-agencies', '/use-cases/product-and-engineering'],
  },
  {
    slug: 'consultancies-and-agencies',
    route: '/use-cases/consultancies-and-agencies',
    navLabel: 'Consultancies and agencies',
    cardTitle: 'Consultancies and agencies',
    cardBody:
      'See what you promised the client, what changed since and what to say on the next call.',
    seoTitle: 'The Timeline for consultancies and agencies',
    seoDescription:
      'Know where each client project stands before the call: commitments, delivery progress and open follow-ups from calls, chat and email, with sources.',
    eyebrow: 'For consultancies and agencies',
    title: 'Where’s the client project?',
    summary:
      'The client moved the date by email, the team agreed a workaround in Slack, and the board still shows last week. Ask before the call and get the current state, with the source for each point.',
    howItWorks: [
      'Capture the client conversations and the internal delivery work: meeting notes, the team email address, Slack or Telegram, and the delivery tools you already use.',
      'Ask “What can I tell the client before our next call?” Open the sources or linked tasks for anything you need to discuss.',
    ],
    blocks: [
      {
        title: 'What we promised',
        body: 'The client’s requirement and the date the team agreed.',
      },
      {
        title: 'What changed',
        body: 'Delivery progress, later requests and remaining blockers.',
      },
      {
        title: 'What happens next',
        body: 'The next owner, follow-up and open question for the call.',
      },
      {
        title: 'When the project changes hands',
        body: 'Ask for a handoff brief with the agreed scope, delivered work, decisions and next client contact. A closed task or merged change does not prove deployment or client acceptance, so the incoming owner should check those separately, along with access.',
      },
    ],
    boundary:
      'People, company and deal records live in the same work record, so contacts stay current without a separate tool. If those records already live in another system, keep that system as the operational source and check the integration directory for supported access. A selected HubSpot pipeline can sync to a Timeline board.',
    example: {
      label: 'Before the call',
      title: 'What can I tell the client?',
      lines: [
        'Client email: confirmation of the field mapping is delayed.',
        'Team voice memo: keep the CSV fallback until the confirmation arrives.',
        'Linked task: validation of the pilot export is blocked.',
        'Before the call: ask for the new confirmation date. Don’t promise the wider rollout yet.',
      ],
    },
    faqs: [
      {
        question: 'Can an internal Slack comment become client fact?',
        answer:
          'It stays an internal statement. Answers distinguish it from direct client evidence.',
      },
      {
        question: 'Can I use my Granola meeting notes?',
        answer:
          'Yes. Connect Granola and select the client’s meeting folders. Captured summaries and available transcripts sit alongside the later discussion and delivery work, so you can ask what was promised and what changed.',
        more: {
          href: '/guides/granola-meeting-notes-with-slack-email-and-project-updates',
          label: 'Use Granola notes before a client call',
        },
      },
      {
        question: 'Can changes here update my CRM?',
        answer: 'Deal updates flow from HubSpot into Timeline. Edit the source deal in HubSpot.',
      },
      {
        question: 'Where can I find a handover checklist?',
        answer:
          'Use the project handover guide to check the current state, decisions, open work, access and client commitments.',
        more: {
          href: '/guides/software-project-handover-checklist-template',
          label: 'Project handover checklist',
        },
      },
      {
        question: 'Can I follow an example in the product?',
        answer:
          'The product tour follows one customer project from a voice memo to the linked project, the blocked task and a cited handoff answer.',
        more: { href: '/product-tour', label: 'Take the product tour' },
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
      {
        file: '32-ask-handoff-dark.png',
        alt: 'A handoff brief in Ask, with account, current state, commitments and open gaps cited.',
        caption: 'Account, current state, commitments and open gaps, each with its source.',
        reshoot:
          'To reshoot after citation redesign and seed update. Keep the same screen, URL and framing.',
        placement: 'after-how-it-works',
      },
    ],
    relatedRoutes: ['/use-cases/founders', '/use-cases/audit-and-ops-firms'],
  },
  {
    slug: 'audit-and-ops-firms',
    route: '/use-cases/audit-and-ops-firms',
    navLabel: 'Audit and ops firms',
    cardTitle: 'Audit and ops firms',
    cardBody:
      'Recover how the team reached a conclusion and which call, email or document it rests on.',
    seoTitle: 'The Timeline for audit and operations firms',
    seoDescription:
      'Recover why the team reached a conclusion and which call, email or document it rests on. Captured sources stay as they arrived, and answers cite them.',
    eyebrow: 'For audit and ops firms',
    title: 'Why did we conclude this, and from which source?',
    summary:
      'Weeks later, someone asks how the team got to a conclusion. The reasoning is spread across a call, an email chain and a working document. Ask, and follow each claim back to the source it came from.',
    howItWorks: [
      'Ask in the web app, Slack or Telegram about the conclusion and anything that changed it later.',
      'Open the web answer to inspect source citations. Chat replies are compact; access follows the identity and conversation where you ask.',
    ],
    blocks: [
      {
        title: 'Sources stay as captured',
        body: 'Captured messages, emails and notes are not rewritten. Summaries and answers are derived from them and link back to them.',
      },
      {
        title: 'Internal stays internal',
        body: 'A team comment stays an internal statement. Answers keep it apart from what the client said or sent.',
      },
      {
        title: 'Changes wait for review',
        body: 'Proposed changes that need a decision wait in Approvals, with the sources that suggested them.',
      },
    ],
    boundary:
      'The Timeline keeps working context with its sources. It is not an evidence archive and does not replace your firm’s documentation or retention policy. Visibility rules apply to every answer, including for workspace owners and admins.',
    example: {
      label: 'Example',
      title: 'Why did we close the access-review point?',
      lines: [
        'Meeting · Review call: the client walks through the removed accounts.',
        'Email · The client sends the updated access export.',
        'Document · The working notes record that the export matches the request.',
        'Answer: closed on the export, with the call and email as supporting sources.',
      ],
    },
    faqs: [
      {
        question: 'Can I search chat, email and calls in one question?',
        answer:
          'Yes, in the web app when the sources are captured and visible to you. Group chat answers have narrower scope. Open the web answer for full source citations.',
      },
      {
        question: 'Does email count?',
        answer: 'Yes, when it’s forwarded, CC’d or BCC’d to the team address.',
      },
      {
        question: 'Can owners and admins see everything?',
        answer: 'No. Owner and admin roles do not bypass private or restricted visibility.',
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
    relatedRoutes: ['/use-cases/consultancies-and-agencies', '/use-cases/product-and-engineering'],
  },
  {
    slug: 'product-and-engineering',
    route: '/use-cases/product-and-engineering',
    navLabel: 'Product and engineering',
    cardTitle: 'Product and engineering',
    cardBody:
      'Keep each task tied to the conversations that change it, and let your agents read the same record.',
    seoTitle: 'The Timeline for product and engineering teams',
    seoDescription:
      'Keep tasks connected to the calls, chat and email that change them. GitHub, Linear and Monday.com activity syncs in, and connected agents read the same record.',
    eyebrow: 'For product and engineering',
    title: 'Is the release blocked, and on what?',
    summary:
      'The code is in GitHub. The reason it’s waiting is in a customer email and a Slack thread. The Timeline keeps the task and the conversation together, so the status you read is the current one.',
    howItWorks: [
      'A reported problem becomes a task. Later messages can update the owner, date or status, with the source kept in its history. Eligible routine changes apply under workspace policy; changes that need a decision wait in Approvals.',
      'Kanban and list views use the same records. GitHub, Linear and Monday.com activity can sync in alongside them.',
    ],
    blocks: [
      {
        title: 'Hand work to the next person',
        body: 'Ask for a handoff brief for one project: decisions, current state, blockers, owners and commitments. The incoming owner can open the sources for anything that matters.',
      },
      {
        title: 'Connect your agents',
        body: 'Claude, ChatGPT, Codex and Grok Build can read permitted context over MCP and add attributed notes back. Agents ask when they need context; nothing is added to their prompts automatically.',
      },
    ],
    boundary:
      'GitHub, Linear and Monday.com stay the places to run their own workflows. The Timeline links their activity to the conversation; edit source-owned fields in the source tool.',
    example: {
      label: 'Example',
      lines: [
        'Meeting: “The pilot export goes out on Thursday.”',
        'Customer email: “Friday works better for us.”',
        'The task keeps the revised plan and the sources explaining the change.',
      ],
    },
    faqs: [
      {
        question: 'Does it replace Linear?',
        answer:
          'No. Linear syncs selected sources into Timeline and remains the place to manage your issue workflow.',
      },
      {
        question: 'Is this another task tool to maintain?',
        answer:
          'Boards organize the same tasks you can inspect individually or ask about. Use the view that suits the work.',
      },
      {
        question: 'Which agents can connect?',
        answer:
          'Compatible MCP clients, including Claude, ChatGPT, Codex and Grok Build. They retrieve context your access allows and can add attributed notes.',
        more: { href: '/agents', label: 'Connect an agent' },
      },
      {
        question: 'Can commitments come from Granola?',
        answer:
          'Yes. Capture a selected Granola folder, then connect the discussion and delivery sources that follow the meeting. A captured commitment can support a task proposal; later evidence can update the plan under your workspace’s approval policy.',
        more: {
          href: '/guides/granola-meeting-notes-with-slack-email-and-project-updates',
          label: 'Follow a Granola commitment across tools',
        },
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
    relatedRoutes: ['/use-cases/founders', '/use-cases/audit-and-ops-firms'],
  },
];

export const USE_CASE_HUB = {
  route: '/use-cases' as const satisfies PublicCanonicalPath,
  seoTitle: 'Use cases by role',
  seoDescription:
    'How founders, consultancies and agencies, audit and ops firms, and product and engineering teams find out where the work stands, from calls, chat and email, with sources.',
  title: 'Your team moves faster than its ticket board.',
  summary:
    'The real status of the pilot, the client project or the finding lives in calls, chat and email. The Timeline keeps that activity together, so anyone can ask where things stand and see the source.',
  directoryHeading: 'Browse by role',
  directoryBody:
    'Each role starts from its own version of one question: where does this actually stand?',
} as const;

export const USE_CASE_PROCESS_HEADINGS = {
  founders: 'Status without the status meeting.',
  'consultancies-and-agencies': 'Walk into the call knowing where things stand.',
  'audit-and-ops-firms': 'Follow the conclusion back to its source.',
  'product-and-engineering': 'From commitment to next step.',
} as const satisfies Record<UseCaseSlug, string>;

export const USE_CASE_CANONICAL_ROUTES = USE_CASES.map((useCase) => useCase.route);

export function findUseCase(slug: string): UseCaseContent | undefined {
  return USE_CASES.find((useCase) => useCase.slug === slug);
}

export function findUseCaseByRoute(route: UseCaseRoute): UseCaseContent {
  const useCase = USE_CASES.find((candidate) => candidate.route === route);
  if (!useCase) throw new Error(`Missing use-case content for ${route}`);
  return useCase;
}
