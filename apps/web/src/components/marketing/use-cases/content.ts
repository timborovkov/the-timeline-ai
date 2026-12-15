import type { MarketingMoreLink } from '@/components/marketing/editorial-more';
import type { MarketingScreenshotCallout } from '@/components/marketing/screenshot-slot';
import type { PublicCanonicalPath } from '@/lib/public-site/types';

export const USE_CASE_ROUTES = {
  founders: '/use-cases/founders',
  consultancies: '/use-cases/consultancies-and-agencies',
  productAndTeamLeads: '/use-cases/product-and-team-leads',
  teamDailyLog: '/use-cases/team-daily-log',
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
  /** Role pages lead the directory; feature pages explain one job across roles. */
  kind: 'role' | 'feature';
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
  /** Feature pages a role page points to. */
  featureRoutes?: readonly UseCaseRoute[];
}

export const USE_CASES: readonly UseCaseContent[] = [
  {
    slug: 'founders',
    kind: 'role',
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
      'Your team moves faster than its ticket board. Ask where the pilot stands and get the current answer, with the call, the Slack thread and the email behind it.',
    problemLine: 'Nobody updated the board after Tuesday’s call. The plan still changed.',
    howItWorks: [
      'Connect where the work already happens: Slack or Telegram, the team email address, meeting notes and the tools you already use.',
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
    relatedRoutes: ['/use-cases/consultancies-and-agencies', '/use-cases/product-and-team-leads'],
    featureRoutes: [
      '/use-cases/team-daily-log',
      '/use-cases/communication-trail',
      '/use-cases/task-board',
    ],
  },
  {
    slug: 'consultancies-and-agencies',
    kind: 'role',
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
      'Ask before the call and get the current state of the client project, with the source for each point. The client moved the date by email, the team agreed a workaround in Slack, and the board still shows last week.',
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
        body: 'Ask for a handoff brief with the agreed scope, delivered work, decisions and next client contact. A closed task or merged change does not prove deployment or client acceptance. The incoming owner should check those separately, along with access.',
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
    relatedRoutes: ['/use-cases/founders', '/use-cases/product-and-team-leads'],
    featureRoutes: [
      '/use-cases/customer-context',
      '/use-cases/onboarding-and-repeat-questions',
      '/use-cases/communication-trail',
    ],
  },
  {
    slug: 'product-and-team-leads',
    kind: 'role',
    route: '/use-cases/product-and-team-leads',
    navLabel: 'Product and team leads',
    cardTitle: 'Product and team leads',
    cardBody:
      'Answer “where are we on this?” without chasing the team, and keep up with people and agents moving faster than the board.',
    seoTitle: 'The Timeline for product and team leads',
    seoDescription:
      'Stop being the team’s status desk. Answer “where are we on this?” from the calls, chat and email where the work moved, and let connected agents read the same record.',
    eyebrow: 'For product and team leads',
    title: 'Where are we on the release?',
    summary:
      'Everyone asks you where things stand. Ask once and answer with the sources. The code is in GitHub. The reason it’s waiting is in a customer email and a Slack thread, and your team of people and agents moves faster than its ticket board.',
    problemLine:
      'Most of your day goes on answering where things stand, and catching up on what changed while you answered.',
    howItWorks: [
      'Ask where the release stands, or read the daily update, instead of collecting status from each person. Every line links to the call, message or email it came from.',
      'Tasks keep up with the conversation: later messages can propose a new owner, date or status, and changes that need a decision wait in Approvals.',
      'Connect your agents over MCP. They read the same record your team does, within your access, and can add attributed notes back.',
    ],
    blocks: [
      {
        title: 'Hand work to the next person or agent',
        body: 'Ask for a handoff brief for one project: decisions, current state, blockers, owners and commitments. The incoming owner can open the sources for anything that matters.',
      },
      {
        title: 'Agents ask, nothing is injected',
        body: 'Claude, ChatGPT, Codex and Grok Build retrieve context when they need it. Nothing is added to their prompts automatically, and they only see what your access allows.',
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
        question: 'Is this a developer tool?',
        answer:
          'No. It starts from calls, chat and email. Code activity from GitHub or Linear can sit alongside the conversation, but the status it gives you is the whole team’s.',
      },
      {
        question: 'Does it replace Linear?',
        answer:
          'No. Linear syncs selected sources into Timeline and remains the place to manage your issue workflow.',
      },
      {
        question: 'Which agents can connect?',
        answer:
          'Compatible MCP clients, including Claude, ChatGPT, Codex and Grok Build. They retrieve context your access allows and can add attributed notes.',
        more: { href: '/agents', label: 'Connect an agent' },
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
        file: '19-agent-tools-dark.png',
        alt: 'Agent connection settings for reading the team record over MCP.',
        caption: 'Connected agents read the same record as the team, within your access.',
        reshoot:
          'To reshoot after citation redesign and seed update. Keep the same screen, URL and framing.',
        placement: 'after-how-it-works',
      },
    ],
    relatedRoutes: ['/use-cases/founders', '/use-cases/consultancies-and-agencies'],
    featureRoutes: [
      '/use-cases/task-board',
      '/use-cases/onboarding-and-repeat-questions',
      '/use-cases/team-daily-log',
    ],
  },
  {
    slug: 'team-daily-log',
    kind: 'feature',
    route: '/use-cases/team-daily-log',
    navLabel: 'Catching up',
    cardTitle: 'Catching up',
    cardBody: 'A daily update for the workspace, written from what the team said and shipped.',
    seoTitle: 'Team daily log, written from your conversations',
    seoDescription:
      'A daily update for your workspace: who did what, what was decided and what’s blocked, written from what the team said and shipped, with links to supporting sources.',
    eyebrow: 'Use case · Catching up',
    title: 'Catch up on what changed while you were away.',
    summary:
      'Read the highlights and follow-ups from captured activity, then ask about a project, a customer or a time window.',
    howItWorks: [
      'The daily update lists highlights, follow-ups and open blockers from activity captured across your team’s tools.',
      'Ask what a person worked on in a date range, or what changed for a customer or project. Both draw on captured activity you have permission to see.',
    ],
    blocks: [
      {
        title: 'Catch up on someone’s work',
        body: 'Ask “What did the release owner work on this week?” to connect recorded assignments, mentions and contributions. Filter Timeline by author when you need the messages and notes that person contributed.',
      },
    ],
    boundary:
      'Filters and answers use captured activity you can see. They do not record hours or provide a complete account of someone’s work.',
    example: {
      label: 'Example',
      lines: [
        'MERGED: New importer (GitHub · PR #482).',
        'DECIDED: Keep the old importer until validation passes (Slack · #pilot-rollout).',
        'BLOCKED: backfill validation before launch (Meeting · launch review).',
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
        question: 'How do I schedule a daily update?',
        answer:
          'Choose a personal briefing and its delivery schedule in Work → Updates. Shared Slack or Telegram delivery is managed separately by a workspace admin.',
        more: { href: '/help/updates', label: 'Set up daily updates' },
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
            detail: 'Tasks and calendar items open from the update.',
          },
        ],
      },
    ],
    relatedRoutes: ['/use-cases/communication-trail', '/use-cases/onboarding-and-repeat-questions'],
  },
  {
    slug: 'communication-trail',
    kind: 'feature',
    route: '/use-cases/communication-trail',
    navLabel: 'Decisions and their history',
    cardTitle: 'Decisions and their history',
    cardBody:
      'Recover an internal decision, its reason and the later conversation that changed it.',
    seoTitle: 'A communication trail across chat, email and calls',
    seoDescription:
      'Find an agreement across chat, email and calls without retracing every conversation.',
    eyebrow: 'Use case · Decisions',
    title: 'Recover the decision and what changed it.',
    summary:
      'Ask what was agreed and what changed it. The answer draws on selected conversations and documents, with sources you can inspect.',
    howItWorks: [
      'Ask in the web app, Slack or Telegram about the agreement and any later change.',
      'Open the web answer to inspect source citations. Chat replies are compact; access follows the identity and conversation where you ask.',
    ],
    example: {
      label: 'Example',
      title: 'What did we promise the customer, and where?',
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
    kind: 'feature',
    route: '/use-cases/customer-context',
    navLabel: 'Customer calls',
    cardTitle: 'Prepare for a customer call',
    cardBody: 'Know what was promised, what changed and what needs a follow-up.',
    seoTitle: 'Prepare for customer calls with the work in context',
    seoDescription:
      'See customer commitments, delivery progress and open follow-ups together before your next call.',
    eyebrow: 'Use case · Customer calls',
    title: 'Prepare for a customer call.',
    summary:
      'See the customer’s requests, your team’s delivery progress and the open commitments in one view before the call.',
    howItWorks: [
      'Capture the customer conversation and the internal delivery work.',
      'Ask “What can I tell the customer before our next call?” Open the sources or linked tasks for anything you need to discuss.',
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
      title: 'What can I tell the customer?',
      lines: [
        'Customer email: confirmation of the field mapping is delayed.',
        'Team voice memo: keep the CSV fallback until the confirmation arrives.',
        'Linked task: validation of the pilot export is blocked.',
        'Before the call: ask for the new confirmation date; do not promise the wider rollout yet.',
      ],
    },
    faqs: [
      {
        question: 'Can I inspect this example in the product?',
        answer:
          'The product tour follows one customer project from a voice memo to the linked project, the blocked task and a cited handoff answer.',
        more: { href: '/product-tour', label: 'Take the product tour' },
      },
      {
        question: 'Can I use my Granola meeting notes?',
        answer:
          'Yes. Connect Granola and select the customer’s meeting folders. Captured summaries and available transcripts sit alongside the later discussion and delivery work, so you can ask what was promised and what changed.',
        more: {
          href: '/guides/granola-meeting-notes-with-slack-email-and-project-updates',
          label: 'Use Granola notes before a customer call',
        },
      },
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
    kind: 'feature',
    route: '/use-cases/task-board',
    navLabel: 'Follow-ups',
    cardTitle: 'Follow through on commitments',
    cardBody: 'Keep tasks connected to the conversations that change them.',
    seoTitle: 'Task boards that keep up with the conversation',
    seoDescription:
      'A first report can suggest a task. Later evidence can suggest an owner, planned date or status change. Kanban and list views included.',
    eyebrow: 'Use case · Follow-ups',
    title: 'Keep the reason and next step with the task.',
    summary:
      'A reported problem can become a proposed task. Later messages can suggest a new owner, date or status, with the source kept in its history.',
    howItWorks: [
      'Eligible routine changes apply under workspace policy and appear in history. Changes that need a decision wait in Approvals.',
      'Kanban and list views use the same records. GitHub, Linear and Monday.com activity can sync in alongside them.',
    ],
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
        question: 'Can commitments come from Granola?',
        answer:
          'Yes. Capture a selected Granola folder, then connect the discussion and delivery sources that follow the meeting. A captured commitment can support a task proposal; later evidence can update the plan under your workspace’s approval policy.',
        more: {
          href: '/guides/granola-meeting-notes-with-slack-email-and-project-updates',
          label: 'Follow a Granola commitment across tools',
        },
      },
      {
        question: 'Is this another task tool to maintain?',
        answer:
          'Boards organize the same tasks you can inspect individually or ask about. Use the view that suits the work.',
      },
      {
        question: 'Does it replace Linear?',
        answer:
          'No. Linear syncs selected sources into Timeline and remains the place to manage your issue workflow.',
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
    kind: 'feature',
    route: '/use-cases/onboarding-and-repeat-questions',
    navLabel: 'Handoffs and repeat questions',
    cardTitle: 'Handoffs and repeat questions',
    cardBody:
      'Give the next teammate or connected agent the decision, progress and remaining work.',
    seoTitle: 'Pick up work with its context',
    seoDescription:
      'Prepare a handover with the current project state, decisions, customer commitments and open work.',
    eyebrow: 'Use case · Handoffs',
    title: 'Pick up the work with its context.',
    summary:
      'The next teammate or connected agent gets what was decided, what changed and what remains open, with sources to check.',
    howItWorks: [
      'Ask for a handoff brief for one project: decisions, current state, blockers, owners and commitments.',
      'Open the sources for consequential claims. The incoming owner can check what is settled, what changed and what still needs confirmation.',
    ],
    whoItsFor:
      'Small remote teams handing work between people, time zones and connected agents. Customer handoffs are another use of the same memory.',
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
        body: 'Include the agreed scope, delivered work, acceptance criteria and next customer contact. A closed task or merged change does not prove deployment or customer acceptance. The incoming owner should verify those separately, along with access.',
      },
    ],
  },
];

export const USE_CASE_HUB = {
  route: '/use-cases' as const satisfies PublicCanonicalPath,
  seoTitle: 'Use cases by role',
  seoDescription:
    'How founders, consultancies and product and team leads find out where the work stands, from calls, chat and email, with sources. Or start from a feature: catching up, decisions, follow-ups, handoffs and customer context.',
  title: 'Your team moves faster than its ticket board.',
  summary:
    'The real status of the pilot or the client project lives in calls, chat and email. The Timeline keeps that activity together, so anyone can ask where things stand and see the source.',
  directoryHeading: 'Browse by role',
  featureHeading: 'Browse by feature',
  featureBody: 'Or start with the job. Each view keeps the evidence connected.',
  directoryBody:
    'Each role starts from its own version of one question: where does this actually stand?',
} as const;

export const USE_CASE_PROCESS_HEADINGS = {
  founders: 'Status without the status meeting.',
  'consultancies-and-agencies': 'Walk into the call knowing where things stand.',
  'product-and-team-leads': 'Keep up without asking around.',
  'team-daily-log': 'Keep the team in the loop.',
  'communication-trail': 'Follow the agreement back to its source.',
  'customer-context': 'Keep the relationship in context.',
  'task-board': 'From commitment to next step.',
  'onboarding-and-repeat-questions': 'Give the next person a head start.',
} as const satisfies Record<UseCaseSlug, string>;

export const USE_CASE_ROLES = USE_CASES.filter((useCase) => useCase.kind === 'role');

export const USE_CASE_JOB_GROUPS = [
  {
    title: 'Understand what happened',
    slugs: ['team-daily-log', 'communication-trail'],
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
