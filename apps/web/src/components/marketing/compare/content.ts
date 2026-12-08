import type { MarketingMore } from '@/components/marketing/editorial-more';
import type { PublicDocumentDates, PublicIsoDate } from '@/lib/public-site/types';

export const COMPARE_HUB_ROUTE = '/compare' as const;

export const COMPARE_SLUGS = [
  'the-timeline-vs-day-ai',
  'the-timeline-vs-folk',
  'the-timeline-vs-glean',
  'the-timeline-vs-geekbot',
  'the-timeline-vs-suda',
  'the-timeline-vs-memorycrow',
  'the-timeline-vs-achiral',
  'the-timeline-vs-gbrain',
  'the-timeline-vs-granola',
] as const;

type CompareSlug = (typeof COMPARE_SLUGS)[number];

export const LEGACY_COMPARE_REDIRECTS = {
  hubspot: '/integrations/hubspot',
  jira: '/integrations',
  linear: '/integrations/linear',
  notion: '/integrations/notion',
} as const;

type LegacyCompareSlug = keyof typeof LEGACY_COMPARE_REDIRECTS;

interface CompareCitation {
  href: `https://${string}`;
  label: string;
}

interface CompareFact {
  claim: string;
  source: CompareCitation;
  reviewedOn?: PublicIsoDate;
}

export interface ComparePageContent {
  slug: CompareSlug;
  route: `/compare/${CompareSlug}`;
  name: string;
  navLabel: string;
  title: string;
  summary: string;
  seoTitle: string;
  seoDescription: string;
  competitorUrl: `https://${string}`;
  /** Extra first-party hosts besides the competitor URL host, such as GitHub plus a hosted product. */
  citationHosts?: readonly string[];
  dates: PublicDocumentDates;
  factsReviewedOn: PublicIsoDate;
  facts: readonly CompareFact[];
  dimensions: readonly { label: string; competitor: string; timeline: string }[];
  timelineSide: string;
  more?: MarketingMore;
  whenCompetitorBetter: string;
}

export const COMPARE_ALTERNATIVES_PHRASE = 'shared work memory, team updates and meeting notes';

export const COMPARE_HUB = {
  route: COMPARE_HUB_ROUTE,
  dates: { modified: '2026-12-08', reviewed: '2026-12-08' },
  title: 'Choose how your team keeps context.',
  summary:
    'Compare shared work memory, team updates and meeting notes through a real internal task. Check how each product connects the decisions, progress and sources your people and agents need.',
  seoTitle: 'Compare The Timeline',
  seoDescription:
    'Compare The Timeline with tools for shared work memory, team updates and meeting notes.',
} as const;

export const COMPARE_PAGES: readonly ComparePageContent[] = [
  {
    slug: 'the-timeline-vs-day-ai',
    dates: {
      modified: '2026-12-08',
      reviewed: '2026-12-08',
    },
    factsReviewedOn: '2026-11-06',
    route: '/compare/the-timeline-vs-day-ai',
    name: 'Day AI',
    navLabel: 'The Timeline vs Day AI',
    title: 'The Timeline vs Day AI',
    summary:
      'Day AI focuses on go-to-market context and named agents. Evaluate The Timeline as a Day AI alternative when internal decisions, delivery progress and handoffs need shared memory across your team and existing agents.',
    seoTitle: 'The Timeline vs Day AI',
    seoDescription:
      'Compare The Timeline with Day AI alternatives for shared work memory, agent context and team workflows. Inspect the dated first-party references.',
    competitorUrl: 'https://day.ai',
    facts: [
      {
        claim:
          'Day AI describes itself as the Context Graph and Agent Control Plane for GTM, and as the context graph and agent control plane to upgrade a go-to-market harness.',
        source: {
          href: 'https://day.ai',
          label: 'day.ai',
        },
      },
      {
        claim:
          'Customer Memory is an LLM-optimized ontology built from automatically permissioned ingestion of team email, calendar, meetings, and Slack, as one central context graph.',
        source: {
          href: 'https://day.ai',
          label: 'day.ai',
        },
      },
      {
        claim:
          'Day agents have names, job descriptions, and titles, live in an org chart, and “nothing went out without your approval.”',
        source: {
          href: 'https://day.ai',
          label: 'day.ai',
        },
      },
    ],
    timelineSide:
      'The Timeline maintains shared work memory from selected internal conversations, documents and tool activity. People and connected agents retrieve projects, tasks, decisions and their history with sources. Try following a customer-driven change into internal delivery work, then retrieve the reason and remaining checks from another agent session.',
    whenCompetitorBetter:
      'Choose Day AI when its go-to-market context graph and named-agent organization match the work you want to delegate. Compare that workflow with continuing an internal project through your existing agents and Timeline memory. Review the current offering on day.ai.',
    dimensions: [
      {
        label: 'Focus',
        competitor: 'A go-to-market context graph and agent control plane.',
        timeline:
          'Shared context for customer commitments, project delivery and team follow-through.',
      },
      {
        label: 'Capture',
        competitor: 'Customer context from email, calendar, meetings and Slack.',
        timeline: 'Selected conversations, meetings, documents and provider activity.',
      },
      {
        label: 'Agent workflow',
        competitor: 'Named agents with roles in the go-to-market organization.',
        timeline: 'Your connected agents read work context and contribute progress through MCP.',
      },
    ],
  },
  {
    slug: 'the-timeline-vs-folk',
    dates: {
      modified: '2026-12-08',
      reviewed: '2026-12-08',
    },
    factsReviewedOn: '2026-11-06',
    route: '/compare/the-timeline-vs-folk',
    name: 'Folk',
    navLabel: 'The Timeline vs Folk',
    title: 'The Timeline vs Folk',
    summary:
      'Folk focuses on sales relationships, prospecting and outreach. Evaluate The Timeline as a Folk alternative for shared work memory around decisions, delivery progress and customer commitments across the team.',
    seoTitle: 'The Timeline vs Folk',
    seoDescription:
      'Compare The Timeline with Folk alternatives for shared work memory, agent context and team workflows. Inspect the dated first-party references.',
    competitorUrl: 'https://www.folk.app',
    facts: [
      {
        claim: 'Folk describes itself as the AI CRM for your entire sales motion.',
        source: {
          href: 'https://www.folk.app',
          label: 'folk.app',
        },
      },
      {
        claim: 'The Folk homepage offers one platform to prospect, enrich, and qualify contacts.',
        source: {
          href: 'https://www.folk.app',
          label: 'folk.app',
        },
      },
      {
        claim:
          'Folk says you can engage leads across channels and record phone conversations with your own number, then review them in Folk.',
        source: {
          href: 'https://www.folk.app',
          label: 'folk.app',
        },
      },
    ],
    timelineSide:
      'The Timeline connects captured customer context to internal projects, tasks, decisions and history. Its shared memory can be retrieved by people and authorized agents. Timeline has its own customer records and native HubSpot capture. Attio and Pipedrive capture are planned. Use a real commitment to check whether the linked delivery context helps your team.',
    whenCompetitorBetter:
      'Choose Folk when prospecting, contact enrichment, outreach and sales relationship management are the primary job. Try Timeline when you need the internal decisions and delivery history around a customer commitment. Check the sales workflows published on folk.app.',
    dimensions: [
      {
        label: 'Focus',
        competitor: 'Prospecting, enriching and qualifying contacts.',
        timeline: 'Following decisions, commitments, projects and tasks.',
      },
      {
        label: 'Work with customers',
        competitor: 'Sales outreach and relationship management.',
        timeline: 'Captured customer context alongside the team’s delivery activity.',
      },
      {
        label: 'Agent access',
        competitor: 'API and MCP access to its sales data model.',
        timeline: 'MCP access to visible work context and permissioned progress-note capture.',
      },
    ],
  },
  {
    slug: 'the-timeline-vs-glean',
    dates: {
      modified: '2026-12-08',
      reviewed: '2026-12-08',
    },
    factsReviewedOn: '2026-11-06',
    route: '/compare/the-timeline-vs-glean',
    name: 'Glean',
    navLabel: 'The Timeline vs Glean',
    title: 'The Timeline vs Glean',
    summary:
      'Glean focuses on enterprise knowledge access. Evaluate The Timeline as a Glean alternative for small remote teams that want shared memory of internal decisions, project progress and the history behind ongoing work.',
    seoTitle: 'The Timeline vs Glean',
    seoDescription:
      'Compare The Timeline with Glean alternatives for shared work memory, agent context and team workflows. Inspect the dated first-party references.',
    competitorUrl: 'https://www.glean.com',
    facts: [
      {
        claim: 'Glean describes itself as enterprise AI that understands your company.',
        source: {
          href: 'https://www.glean.com',
          label: 'glean.com',
        },
      },
    ],
    timelineSide:
      'The Timeline captures selected sources and maintains connected projects, tasks, decisions and source-linked history. People and authorized agents can retrieve that work memory. Compare a changed project decision and its next step, while checking each product’s source coverage and administrative controls for your team.',
    whenCompetitorBetter:
      'Choose Glean when enterprise-wide knowledge retrieval, its connector catalogue and enterprise controls are your primary requirements. Test the same internal project question in both products and inspect the sources and remaining work. Review Glean’s published capabilities on glean.com.',
    dimensions: [
      {
        label: 'Focus',
        competitor: 'Enterprise search and AI over connected company knowledge.',
        timeline: 'Questions about what changed, what was agreed and what still needs doing.',
      },
      {
        label: 'Coverage',
        competitor: 'A broad enterprise connector catalogue with permission-aware retrieval.',
        timeline: 'Selected sources and supported capture, with explicit history limits.',
      },
      {
        label: 'Evaluation',
        competitor: 'Check enterprise source coverage and required administrative controls.',
        timeline:
          'Try a live project: follow a decision from its source to current work and later changes.',
      },
    ],
  },
  {
    slug: 'the-timeline-vs-geekbot',
    dates: {
      modified: '2026-12-08',
      reviewed: '2026-12-08',
    },
    factsReviewedOn: '2026-11-06',
    route: '/compare/the-timeline-vs-geekbot',
    name: 'Geekbot',
    navLabel: 'The Timeline vs Geekbot',
    title: 'The Timeline vs Geekbot',
    summary:
      'Geekbot collects async standup responses, polls and surveys. Evaluate The Timeline as a Geekbot alternative when you want updates drawn from captured internal work and a shared history people and agents can ask about.',
    seoTitle: 'The Timeline vs Geekbot',
    seoDescription:
      'Compare The Timeline with Geekbot alternatives for shared work memory, agent context and team workflows. Inspect the dated first-party references.',
    competitorUrl: 'https://geekbot.com',
    facts: [
      {
        claim:
          'Geekbot describes itself as the easiest way to run standups, polls and surveys in Slack and Microsoft Teams.',
        source: {
          href: 'https://geekbot.com',
          label: 'geekbot.com',
        },
      },
      {
        claim:
          'Geekbot kicks off a standup in Slack or Teams, teammates respond, and updates are shared; scheduled summaries highlight participation, blockers and sentiment.',
        source: {
          href: 'https://geekbot.com',
          label: 'geekbot.com',
        },
      },
    ],
    timelineSide:
      'The Timeline generates updates from selected captured activity and keeps that activity connected to projects, tasks, decisions and their history. Teammates and agents can ask why something changed. People still supply plans, confidence and help requests the captured record cannot establish. Timeline does not run standup questionnaires.',
    whenCompetitorBetter:
      'Choose Geekbot when you need scheduled questions that collect fresh plans, blockers, polls or survey responses in Slack or Microsoft Teams. Try Timeline for a briefing drawn from work already captured and follow-up questions about its history. Review the check-in workflow on geekbot.com.',
    dimensions: [
      {
        label: 'Starting point',
        competitor: 'Scheduled standup questions, polls and surveys in Slack or Microsoft Teams.',
        timeline: 'Captured conversations and activity from selected work tools.',
      },
      {
        label: 'Update content',
        competitor: 'Teammates provide their plans, blockers and responses.',
        timeline: 'Updates summarize recorded progress, blockers and follow-ups.',
      },
      {
        label: 'Follow-up',
        competitor: 'Discuss a response in the team’s chat workflow.',
        timeline: 'Ask about the work history and open supporting sources in the web app.',
      },
    ],
  },
  {
    slug: 'the-timeline-vs-suda',
    dates: {
      modified: '2026-12-08',
      reviewed: '2026-12-08',
    },
    factsReviewedOn: '2026-11-06',
    route: '/compare/the-timeline-vs-suda',
    name: 'Suda',
    navLabel: 'The Timeline vs Suda',
    title: 'The Timeline vs Suda',
    summary:
      'Both products provide connected context for people and agents. Evaluate The Timeline as a Suda alternative by recovering an internal decision, inspecting its changes and following the related project or task.',
    seoTitle: 'The Timeline vs Suda',
    seoDescription:
      'Compare The Timeline with Suda alternatives for shared work memory, agent context and team workflows. Inspect the dated first-party references.',
    competitorUrl: 'https://suda.so',
    facts: [
      {
        claim:
          'Suda describes itself as the company brain for a team and enterprise: one permissioned context graph that people and AI agents can read.',
        source: {
          href: 'https://suda.so/',
          label: 'suda.so',
        },
      },
      {
        claim:
          'Suda says any AI that speaks MCP can query the graph, and that people can also ask context from Slack.',
        source: {
          href: 'https://suda.so/',
          label: 'suda.so',
        },
      },
      {
        claim:
          'Suda says the graph is self-updating: stale facts retire and conflicting facts resolve automatically.',
        source: {
          href: 'https://suda.so/',
          label: 'suda.so',
        },
      },
    ],
    timelineSide:
      'The Timeline maintains shared work memory from selected internal activity: connected records, relationships, change history and background summaries. Agents retrieve permitted context over MCP and can contribute attributed notes with capture permission. Test a decision that changed and inspect the accepted record, supporting sources and pending updates.',
    more: {
      href: '/guides/what-is-a-company-brain',
      label: 'What is a company brain',
    },
    whenCompetitorBetter:
      'Choose Suda when its connected-source coverage and permissioned context graph fit your team’s workflow. Compare the same decision and later changes in both products, including how much interpretation and maintenance your team still needs. Review Suda’s published offering on suda.so.',
    dimensions: [
      {
        label: 'Shared context',
        competitor:
          'A permissioned context graph from connected tools such as Slack, Notion and Linear.',
        timeline:
          'A work record linking captured activity to people, projects, tasks and decisions.',
      },
      {
        label: 'Access',
        competitor: 'People can ask from Slack; MCP clients can query the graph.',
        timeline:
          'Ask in the web app or supported chat surfaces; agents can read and contribute through MCP.',
      },
      {
        label: 'Evaluation',
        competitor: 'Check that its connected-source coverage and graph fit your team’s questions.',
        timeline:
          'Try a customer call or project handoff: inspect the answer, current work and change history together.',
      },
    ],
  },
  {
    slug: 'the-timeline-vs-memorycrow',
    dates: {
      modified: '2026-12-08',
      reviewed: '2026-12-08',
    },
    factsReviewedOn: '2026-11-06',
    route: '/compare/the-timeline-vs-memorycrow',
    name: 'MemoryCrow',
    navLabel: 'The Timeline vs MemoryCrow',
    title: 'The Timeline vs MemoryCrow',
    summary:
      'Both products give agents shared context. Evaluate The Timeline as a MemoryCrow alternative when you also want to inspect ongoing projects, tasks, decisions and their history alongside agent retrieval.',
    seoTitle: 'The Timeline vs MemoryCrow',
    seoDescription:
      'Compare The Timeline with MemoryCrow alternatives for shared work memory, agent context and team workflows. Inspect the dated first-party references.',
    competitorUrl: 'https://memorycrow.com',
    facts: [
      {
        claim:
          'MemoryCrow describes itself as one team memory for every AI: connect Slack, docs, tickets and code, then ask from Claude, ChatGPT or Cursor and get the current answer with citations and permissions intact.',
        source: {
          href: 'https://memorycrow.com/',
          label: 'memorycrow.com',
        },
      },
      {
        claim:
          'MemoryCrow says it does not replace Slack, Notion, GitHub or Linear: those tools stay where work happens, and MemoryCrow is a memory layer beside them.',
        source: {
          href: 'https://memorycrow.com/faq/',
          label: 'memorycrow.com/faq',
        },
      },
      {
        claim:
          'MemoryCrow says Claude, Cursor, ChatGPT and other MCP-compatible clients can connect, and that agents can write useful facts, decisions and handoffs into memory with a selected scope.',
        source: {
          href: 'https://memorycrow.com/faq/',
          label: 'memorycrow.com/faq',
        },
      },
    ],
    timelineSide:
      'The Timeline combines agent access with connected work records, source-linked history, background summaries, daily updates and reviewable changes. People and authorized agents use the same captured memory. Test retrieving a decision, adding an authorized progress note and continuing from another session, then inspect the related work in the workspace.',
    whenCompetitorBetter:
      'Choose MemoryCrow when its shared-recall workflow inside your AI clients fits the job. Compare the same scoped handoff and later decision change in both products, and check whether Timeline’s work views and history help your team continue. Review current plans and behavior on memorycrow.com.',
    dimensions: [
      {
        label: 'Shared context',
        competitor: 'Connects chat, documents, tickets and code for cited recall inside AI tools.',
        timeline: 'Connects captured sources with a visible work history and linked records.',
      },
      {
        label: 'Agent contributions',
        competitor: 'Agents can write facts, decisions and handoffs with a selected scope.',
        timeline: 'Authorized agents can save progress notes as evidence for the team.',
      },
      {
        label: 'Team workflow',
        competitor: 'Recall in Claude, ChatGPT, Cursor and other MCP clients.',
        timeline:
          'Agent access alongside web views for tasks, projects, updates and review exceptions.',
      },
    ],
  },
  {
    slug: 'the-timeline-vs-achiral',
    dates: {
      modified: '2026-12-08',
      reviewed: '2026-12-08',
    },
    factsReviewedOn: '2026-11-06',
    route: '/compare/the-timeline-vs-achiral',
    name: 'Achiral',
    navLabel: 'The Timeline vs Achiral',
    title: 'The Timeline vs Achiral',
    summary:
      'Achiral emphasizes organizational memory with shared and personal assistants. Evaluate The Timeline as an Achiral alternative for shared internal-work memory used by your team and the agents you already work with.',
    seoTitle: 'The Timeline vs Achiral',
    seoDescription:
      'Compare The Timeline with Achiral alternatives for shared work memory, agent context and team workflows. Inspect the dated first-party references.',
    competitorUrl: 'https://achiral.ai',
    facts: [
      {
        claim:
          'Achiral lists connectors including Slack, Microsoft Teams, Notion, Google Workspace, Linear, Asana, GitHub, Jira, HubSpot, Salesforce, Zendesk and Intercom.',
        source: {
          href: 'https://achiral.ai/',
          label: 'achiral.ai',
        },
      },
      {
        claim:
          'Achiral says memories form by passive capture from everyday work, stay current with mathematical decay, and that nothing becomes a durable core memory without human confirmation. It also names MCP extensions among the ways it works with a stack.',
        source: {
          href: 'https://achiral.ai/',
          label: 'achiral.ai',
        },
      },
      {
        claim:
          'Achiral says every member gets a personal executive assistant and the organization gets one shared Chiro, which draft work and act on shared memory with approval.',
        source: {
          href: 'https://achiral.ai/pricing',
          label: 'achiral.ai/pricing',
        },
      },
    ],
    timelineSide:
      'The Timeline connects selected internal discussions, documents and tool activity to projects, tasks, decisions and their history. People and authorized agents retrieve the captured context and can add attributed handoffs. Compare a real internal decision and follow-up task, including the review and correction work each product needs.',
    whenCompetitorBetter:
      'Choose Achiral when its shared Chiro and personal-assistant workflows match your needs. Compare how your existing agents continue a project with Timeline’s shared memory, and verify the connected sources and controls you require. Review the assistant and memory model published on achiral.ai.',
    dimensions: [
      {
        label: 'Capture',
        competitor: 'Memory formed from daily work and connected tools.',
        timeline: 'Selected activity and reference documents linked to work records.',
      },
      {
        label: 'Maintenance',
        competitor: 'Its published model requires human confirmation before durable core memory.',
        timeline:
          'Eligible routine changes apply under workspace policy; exceptions wait for review.',
      },
      {
        label: 'Daily use',
        competitor: 'Personal assistants and shared Chiro work with organizational memory.',
        timeline:
          'People and connected agents ask about work, contribute context and follow tasks and updates.',
      },
    ],
  },
  {
    slug: 'the-timeline-vs-gbrain',
    dates: {
      modified: '2026-12-08',
      reviewed: '2026-12-08',
    },
    factsReviewedOn: '2026-11-29',
    route: '/compare/the-timeline-vs-gbrain',
    name: 'GBrain',
    navLabel: 'The Timeline vs GBrain',
    title: 'The Timeline vs GBrain',
    summary:
      'GBrain centres files and agent retrieval. Timeline maintains shared work memory around internal projects, tasks, decisions and their source-linked history.',
    seoTitle: 'The Timeline vs GBrain',
    seoDescription:
      'GBrain centres files and agent retrieval. Timeline maintains shared work memory around internal projects, tasks, decisions and their source-linked history.',
    competitorUrl: 'https://github.com/garrytan/gbrain',
    citationHosts: ['gbrain.io'],
    facts: [
      {
        claim:
          'GBrain supports a file-based company brain with ingestion workflows and agent retrieval. The open-source project is MIT-licensed; hosted gbrain.io is a separate option.',
        source: {
          href: 'https://github.com/garrytan/gbrain',
          label: 'GBrain project and documentation',
        },
        reviewedOn: '2026-11-29',
      },
    ],
    timelineSide:
      'Choose Timeline when an internal decision, project handoff or next task needs the team’s reasoning and progress together. People and agents retrieve the same connected records and source-linked history, within their access.',
    more: {
      href: '/guides/what-is-a-company-brain',
      label: 'What is a company brain',
    },
    whenCompetitorBetter:
      'Choose GBrain if owning and operating a file-based company brain is central to your workflow. Evaluate hosted gbrain.io separately from the open-source project.',
    dimensions: [
      {
        label: 'Capture',
        competitor:
          'Markdown files plus documented ingestion paths for conversations, files and connected accounts.',
        timeline:
          'Selected conversations, notes, meetings and provider activity enter a shared work record.',
      },
      {
        label: 'Keep context current',
        competitor: 'Update and sync the brain through its file and ingestion workflows.',
        timeline:
          'Eligible record changes apply under workspace policy; history and review exceptions stay visible.',
      },
      {
        label: 'Use and operate it',
        competitor:
          'MIT-licensed self-hosted GBrain; gbrain.io is a separate hosted option for shared agent context.',
        timeline:
          'Ask and explore in the web app, or read and contribute through MCP. Hosted and private self-hosting options.',
      },
    ],
  },
  {
    slug: 'the-timeline-vs-granola',
    dates: {
      modified: '2026-12-08',
      reviewed: '2026-12-08',
    },
    factsReviewedOn: '2026-11-29',
    route: '/compare/the-timeline-vs-granola',
    name: 'Granola',
    navLabel: 'The Timeline vs Granola',
    title: 'The Timeline vs Granola',
    summary:
      'Granola starts with your meetings. The Timeline connects meetings with the conversations and delivery work that happen before and after them.',
    seoTitle: 'The Timeline vs Granola',
    seoDescription:
      'Granola starts with your meetings. The Timeline connects meetings with the conversations and delivery work that happen before and after them.',
    competitorUrl: 'https://www.granola.ai',
    facts: [
      {
        claim:
          'Granola describes itself as the AI notepad for back-to-back meetings: notes, actions and memory, without a meeting bot. It uses computer audio so it does not invite a bot, and it works with Zoom, Google Meet, Teams and other meeting apps.',
        source: {
          href: 'https://www.granola.ai',
          label: 'granola.ai',
        },
      },
      {
        claim:
          'Granola syncs with the calendar and prepares a Brief before every external meeting. After the meeting, notes, action items and follow-ups are ready. Notes are private by default and can be shared.',
        source: {
          href: 'https://www.granola.ai',
          label: 'granola.ai',
        },
      },
      {
        claim: 'Granola offers chat over meeting context and MCP access to meeting notes.',
        source: {
          href: 'https://www.granola.ai',
          label: 'granola.ai',
        },
      },
    ],
    timelineSide:
      'Connect Granola with an API key and select folders for summaries and available transcripts. Timeline connects those meeting decisions to internal discussions, project history and implementation progress. People and agents can retrieve that shared memory to continue the work, within their access.',
    more: [
      { href: '/integrations/granola', label: 'Granola setup and capture limits' },
      {
        href: '/guides/granola-meeting-notes-with-slack-email-and-project-updates',
        label: 'Use Granola alongside the team’s work',
      },
    ],
    whenCompetitorBetter:
      'Choose Granola when your main need is a meeting notepad and recall across calls, especially device-audio capture without a bot.',
    dimensions: [
      {
        label: 'Capture',
        competitor: 'Meeting notes from device audio, without inviting a meeting bot.',
        timeline:
          'Selected Granola folders, Timeline’s meeting bot or uploaded notes, alongside chats, email, documents and provider activity.',
      },
      {
        label: 'Continue afterwards',
        competitor: 'Meeting notes, action items, chat and pre-meeting briefs.',
        timeline:
          'Connected tasks, projects and decisions with source-linked history and scheduled work updates.',
      },
      {
        label: 'Use with agents',
        competitor: 'MCP access to meeting notes.',
        timeline:
          'MCP lets agents retrieve work context and contribute progress notes with permission.',
      },
    ],
  },
];

export function findComparePage(slug: string): ComparePageContent | undefined {
  return COMPARE_PAGES.find((page) => page.slug === slug);
}

export function findComparePageByRoute(route: string): ComparePageContent | undefined {
  return COMPARE_PAGES.find((page) => page.route === route);
}

export function isLegacyCompareSlug(slug: string): slug is LegacyCompareSlug {
  return Object.hasOwn(LEGACY_COMPARE_REDIRECTS, slug);
}
