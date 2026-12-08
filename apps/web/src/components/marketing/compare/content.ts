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
] as const;

type CompareSlug = (typeof COMPARE_SLUGS)[number];

export const LEGACY_COMPARE_REDIRECTS = {
  hubspot: '/integrations/hubspot',
  jira: '/integrations/jira',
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
  dates: PublicDocumentDates;
  factsReviewedOn: PublicIsoDate;
  facts: readonly CompareFact[];
  timelineSide: string;
  whenCompetitorBetter: string;
}

export const COMPARE_HUB = {
  route: COMPARE_HUB_ROUTE,
  dates: { modified: '2026-12-08', reviewed: '2026-12-08' },
  title: 'Choose how your team keeps context.',
  summary:
    'Compare shared memory, team updates and customer context through a real task. Looking at Day AI, Folk, Glean, Geekbot, Suda, MemoryCrow or Achiral alternatives? Start with the workflow your team and agents need, then inspect the dated first-party references.',
  seoTitle: 'Compare The Timeline',
  seoDescription:
    "Looking for Day AI, Folk, Glean, Geekbot, Suda, MemoryCrow or Achiral alternatives? Compare each with The Timeline. Facts cite each company's own site.",
} as const;

export const COMPARE_PAGES: readonly ComparePageContent[] = [
  {
    slug: 'the-timeline-vs-day-ai',
    dates: { modified: '2026-12-08', reviewed: '2026-12-08' },
    factsReviewedOn: '2026-11-06',
    route: '/compare/the-timeline-vs-day-ai',
    name: 'Day AI',
    navLabel: 'The Timeline vs Day AI',
    title: 'The Timeline vs Day AI',
    summary:
      'Day AI focuses on go-to-market context and named agents. Evaluate The Timeline as a Day AI alternative when internal decisions, delivery progress and handoffs need shared memory across your team and existing agents.',
    seoTitle: 'Day AI alternatives: The Timeline vs Day AI',
    seoDescription:
      'Compare The Timeline with Day AI alternatives for shared work memory, agent context and team workflows. Inspect the dated first-party references.',
    competitorUrl: 'https://day.ai',
    facts: [
      {
        claim:
          'Day AI describes itself as the Context Graph and Agent Control Plane for GTM, and as the context graph and agent control plane to upgrade a go-to-market harness.',
        source: { href: 'https://day.ai', label: 'day.ai' },
      },
      {
        claim:
          'Customer Memory is an LLM-optimized ontology built from automatically permissioned ingestion of team email, calendar, meetings, and Slack, as one central context graph.',
        source: { href: 'https://day.ai', label: 'day.ai' },
      },
      {
        claim:
          'Day agents have names, job descriptions, and titles, live in an org chart, and “nothing went out without your approval.”',
        source: { href: 'https://day.ai', label: 'day.ai' },
      },
    ],
    timelineSide:
      'The Timeline maintains shared work memory from selected internal conversations, documents and tool activity. People and connected agents retrieve projects, tasks, decisions and their history with sources. Try following a customer-driven change into internal delivery work, then retrieve the reason and remaining checks from another agent session.',
    whenCompetitorBetter:
      'Choose Day AI when its go-to-market context graph and named-agent organization match the work you want to delegate. Compare that workflow with continuing an internal project through your existing agents and Timeline memory. Review the current offering on day.ai.',
  },
  {
    slug: 'the-timeline-vs-folk',
    dates: { modified: '2026-12-08', reviewed: '2026-12-08' },
    factsReviewedOn: '2026-11-06',
    route: '/compare/the-timeline-vs-folk',
    name: 'Folk',
    navLabel: 'The Timeline vs Folk',
    title: 'The Timeline vs Folk',
    summary:
      'Folk focuses on sales relationships, prospecting and outreach. Evaluate The Timeline as a Folk alternative for shared work memory around decisions, delivery progress and customer commitments across the team.',
    seoTitle: 'Folk alternatives: The Timeline vs Folk',
    seoDescription:
      'Compare The Timeline with Folk alternatives for shared work memory, agent context and team workflows. Inspect the dated first-party references.',
    competitorUrl: 'https://www.folk.app',
    facts: [
      {
        claim: 'Folk describes itself as the AI CRM for your entire sales motion.',
        source: { href: 'https://www.folk.app', label: 'folk.app' },
      },
      {
        claim: 'The Folk homepage offers one platform to prospect, enrich, and qualify contacts.',
        source: { href: 'https://www.folk.app', label: 'folk.app' },
      },
      {
        claim:
          'Folk says you can engage leads across channels and record phone conversations with your own number, then review them in Folk.',
        source: { href: 'https://www.folk.app', label: 'folk.app' },
      },
      {
        claim:
          'Folk publishes a shared sales data model fed by 30+ integrations, plus API and MCP access for agents.',
        source: { href: 'https://www.folk.app', label: 'folk.app' },
      },
    ],
    timelineSide:
      'The Timeline connects captured customer context to internal projects, tasks, decisions and history. Its shared memory can be retrieved by people and authorized agents. Timeline has its own customer records; native HubSpot, Attio and Pipedrive ingest is planned. Use a real commitment to check whether the linked delivery context helps your team.',
    whenCompetitorBetter:
      'Choose Folk when prospecting, contact enrichment, outreach and sales relationship management are the primary job. Try Timeline when you need the internal decisions and delivery history around a customer commitment. Check the sales workflows published on folk.app.',
  },
  {
    slug: 'the-timeline-vs-glean',
    dates: { modified: '2026-12-08', reviewed: '2026-12-08' },
    factsReviewedOn: '2026-11-06',
    route: '/compare/the-timeline-vs-glean',
    name: 'Glean',
    navLabel: 'The Timeline vs Glean',
    title: 'The Timeline vs Glean',
    summary:
      'Glean focuses on enterprise knowledge access. Evaluate The Timeline as a Glean alternative for small remote teams that want shared memory of internal decisions, project progress and the history behind ongoing work.',
    seoTitle: 'Glean alternatives: The Timeline vs Glean',
    seoDescription:
      'Compare The Timeline with Glean alternatives for shared work memory, agent context and team workflows. Inspect the dated first-party references.',
    competitorUrl: 'https://www.glean.com',
    facts: [
      {
        claim: 'Glean describes itself as enterprise AI that understands your company.',
        source: { href: 'https://www.glean.com', label: 'glean.com' },
      },
      {
        claim:
          'The Glean homepage lists Slack, Google Drive, Jira, Confluence, SharePoint, GitHub and Salesforce among connected tools, and says it connects to 275+ work apps and data sources.',
        source: { href: 'https://www.glean.com', label: 'glean.com' },
      },
      {
        claim:
          'Glean says access is permission-aware from day one: users only see what they are allowed to see, with Glean Protect and published ISO 42001, HIPAA, TX-RAMP Level 2, SOC 2 Type II, ISO 27001 and GDPR marks.',
        source: { href: 'https://www.glean.com', label: 'glean.com' },
      },
    ],
    timelineSide:
      'The Timeline captures selected sources and maintains connected projects, tasks, decisions and source-linked history. People and authorized agents can retrieve that work memory. Compare a changed project decision and its next step, while checking each product’s source coverage and administrative controls for your team.',
    whenCompetitorBetter:
      'Choose Glean when enterprise-wide knowledge retrieval, its connector catalogue and enterprise controls are your primary requirements. Test the same internal project question in both products and inspect the sources and remaining work. Review Glean’s published capabilities on glean.com.',
  },
  {
    slug: 'the-timeline-vs-geekbot',
    dates: { modified: '2026-12-08', reviewed: '2026-12-08' },
    factsReviewedOn: '2026-11-06',
    route: '/compare/the-timeline-vs-geekbot',
    name: 'Geekbot',
    navLabel: 'The Timeline vs Geekbot',
    title: 'The Timeline vs Geekbot',
    summary:
      'Geekbot collects async standup responses, polls and surveys. Evaluate The Timeline as a Geekbot alternative when you want updates drawn from captured internal work and a shared history people and agents can ask about.',
    seoTitle: 'Geekbot alternatives: The Timeline vs Geekbot',
    seoDescription:
      'Compare The Timeline with Geekbot alternatives for shared work memory, agent context and team workflows. Inspect the dated first-party references.',
    competitorUrl: 'https://geekbot.com',
    facts: [
      {
        claim:
          'Geekbot describes itself as the easiest way to run standups, polls and surveys in Slack and Microsoft Teams.',
        source: { href: 'https://geekbot.com', label: 'geekbot.com' },
      },
      {
        claim: 'Geekbot is free for teams of up to 10 users, with no credit card required.',
        source: { href: 'https://geekbot.com', label: 'geekbot.com' },
      },
      {
        claim:
          'Geekbot kicks off a standup in Slack or Teams, teammates respond, and updates are shared; scheduled summaries highlight participation, blockers and sentiment.',
        source: { href: 'https://geekbot.com', label: 'geekbot.com' },
      },
    ],
    timelineSide:
      'The Timeline generates updates from selected captured activity and keeps that activity connected to projects, tasks, decisions and their history. Teammates and agents can ask why something changed. People still supply plans, confidence and help requests the captured record cannot establish. Timeline does not run standup questionnaires.',
    whenCompetitorBetter:
      'Choose Geekbot when you need scheduled questions that collect fresh plans, blockers, polls or survey responses in Slack or Microsoft Teams. Try Timeline for a briefing drawn from work already captured and follow-up questions about its history. Review the check-in workflow on geekbot.com.',
  },
  {
    slug: 'the-timeline-vs-suda',
    dates: { modified: '2026-12-08', reviewed: '2026-12-08' },
    factsReviewedOn: '2026-11-06',
    route: '/compare/the-timeline-vs-suda',
    name: 'Suda',
    navLabel: 'The Timeline vs Suda',
    title: 'The Timeline vs Suda',
    summary:
      'Both products provide connected context for people and agents. Evaluate The Timeline as a Suda alternative by recovering an internal decision, inspecting its changes and following the related project or task.',
    seoTitle: 'Suda alternatives: The Timeline vs Suda',
    seoDescription:
      'Compare The Timeline with Suda alternatives for shared work memory, agent context and team workflows. Inspect the dated first-party references.',
    competitorUrl: 'https://suda.so',
    facts: [
      {
        claim:
          'Suda describes itself as the company brain for a team and enterprise: one permissioned context graph that people and AI agents can read.',
        source: { href: 'https://suda.so/', label: 'suda.so' },
      },
      {
        claim:
          'Suda says it turns what is scattered across tools such as Notion, Slack and Linear into a living context graph, and that it ingests from more than 700 sources.',
        source: { href: 'https://suda.so/', label: 'suda.so' },
      },
      {
        claim:
          'Suda says any AI that speaks MCP can query the graph, and that people can also ask context from Slack.',
        source: { href: 'https://suda.so/', label: 'suda.so' },
      },
      {
        claim:
          'Suda says the graph is self-updating: stale facts retire and conflicting facts resolve automatically.',
        source: { href: 'https://suda.so/', label: 'suda.so' },
      },
      {
        claim:
          'Suda publishes Free at $0 with 1,000 credits and 1 to 5 seats, Business at $20 per user per month with 12,000 credits and up to 50 seats (top-up $10 per 10,000 credits), and custom Enterprise billing.',
        source: { href: 'https://suda.so/', label: 'suda.so' },
      },
    ],
    timelineSide:
      'The Timeline maintains shared work memory from selected internal activity: connected records, relationships, change history and background summaries. Agents retrieve permitted context over MCP and can contribute attributed notes with capture permission. Test a decision that changed and inspect the accepted record, supporting sources and pending updates.',
    whenCompetitorBetter:
      'Choose Suda when its connected-source coverage and permissioned context graph fit your team’s workflow. Compare the same decision and later changes in both products, including how much interpretation and maintenance your team still needs. Review Suda’s published offering on suda.so.',
  },
  {
    slug: 'the-timeline-vs-memorycrow',
    dates: { modified: '2026-12-08', reviewed: '2026-12-08' },
    factsReviewedOn: '2026-11-06',
    route: '/compare/the-timeline-vs-memorycrow',
    name: 'MemoryCrow',
    navLabel: 'The Timeline vs MemoryCrow',
    title: 'The Timeline vs MemoryCrow',
    summary:
      'Both products give agents shared context. Evaluate The Timeline as a MemoryCrow alternative when you also want to inspect ongoing projects, tasks, decisions and their history alongside agent retrieval.',
    seoTitle: 'MemoryCrow alternatives: The Timeline vs MemoryCrow',
    seoDescription:
      'Compare The Timeline with MemoryCrow alternatives for shared work memory, agent context and team workflows. Inspect the dated first-party references.',
    competitorUrl: 'https://memorycrow.com',
    facts: [
      {
        claim:
          'MemoryCrow describes itself as one team memory for every AI: connect Slack, docs, tickets and code, then ask from Claude, ChatGPT or Cursor and get the current answer with citations and permissions intact.',
        source: { href: 'https://memorycrow.com/', label: 'memorycrow.com' },
      },
      {
        claim:
          'MemoryCrow says it does not replace Slack, Notion, GitHub or Linear: those tools stay where work happens, and MemoryCrow is a memory layer beside them.',
        source: { href: 'https://memorycrow.com/faq/', label: 'memorycrow.com/faq' },
      },
      {
        claim:
          'MemoryCrow says Claude, Cursor, ChatGPT and other MCP-compatible clients can connect, and that agents can write useful facts, decisions and handoffs into memory with a selected scope.',
        source: { href: 'https://memorycrow.com/faq/', label: 'memorycrow.com/faq' },
      },
      {
        claim:
          'MemoryCrow says if it cannot prove an answer it abstains, rather than inventing a confident answer.',
        source: { href: 'https://memorycrow.com/', label: 'memorycrow.com' },
      },
      {
        claim:
          'MemoryCrow publishes plans that meter stored memory, not questions: Personal includes 150 memories a month, Team includes 500 memories a month for up to 50 members on flat workspace pricing, recall is unlimited, one-time packs start at $15 for 100 memories, and a 7-day trial is offered. Personal and Team list prices are on the pricing page.',
        source: { href: 'https://memorycrow.com/pricing/', label: 'memorycrow.com/pricing' },
      },
    ],
    timelineSide:
      'The Timeline combines agent access with connected work records, source-linked history, background summaries, daily updates and reviewable changes. People and authorized agents use the same captured memory. Test retrieving a decision, adding an authorized progress note and continuing from another session, then inspect the related work in the workspace.',
    whenCompetitorBetter:
      'Choose MemoryCrow when its shared-recall workflow inside your AI clients fits the job. Compare the same scoped handoff and later decision change in both products, and check whether Timeline’s work views and history help your team continue. Review current plans and behavior on memorycrow.com.',
  },
  {
    slug: 'the-timeline-vs-achiral',
    dates: { modified: '2026-12-08', reviewed: '2026-12-08' },
    factsReviewedOn: '2026-11-06',
    route: '/compare/the-timeline-vs-achiral',
    name: 'Achiral',
    navLabel: 'The Timeline vs Achiral',
    title: 'The Timeline vs Achiral',
    summary:
      'Achiral emphasizes organizational memory with shared and personal assistants. Evaluate The Timeline as an Achiral alternative for shared internal-work memory used by your team and the agents you already work with.',
    seoTitle: 'Achiral alternatives: The Timeline vs Achiral',
    seoDescription:
      'Compare The Timeline with Achiral alternatives for shared work memory, agent context and team workflows. Inspect the dated first-party references.',
    competitorUrl: 'https://achiral.ai',
    facts: [
      {
        claim:
          'Achiral describes itself as an AI memory platform for teams of people and agents. Inspired by ACT-R, a research model of how people remember and forget, memory forms from daily work, strengthens with reuse, fades when unused, and is available through chat, the API, apps and agents.',
        source: { href: 'https://achiral.ai/', label: 'achiral.ai' },
      },
      {
        claim:
          'Achiral lists connectors including Slack, Microsoft Teams, Notion, Google Workspace, Linear, Asana, GitHub, Jira, HubSpot, Salesforce, Zendesk and Intercom.',
        source: { href: 'https://achiral.ai/', label: 'achiral.ai' },
      },
      {
        claim:
          'Achiral says memories form by passive capture from everyday work, stay current with mathematical decay, and that nothing becomes a durable core memory without human confirmation. It also names MCP extensions among the ways it works with a stack.',
        source: { href: 'https://achiral.ai/', label: 'achiral.ai' },
      },
      {
        claim:
          'Achiral says every member gets a personal executive assistant and the organization gets one shared Chiro, which draft work and act on shared memory with approval.',
        source: { href: 'https://achiral.ai/pricing', label: 'achiral.ai/pricing' },
      },
      {
        claim:
          'Achiral publishes Founder free for up to 2 seats, Team from $30 per seat per month with rates that step down by tier, plus add-ons of $10 per agent per month and $19 per published app per month.',
        source: { href: 'https://achiral.ai/pricing', label: 'achiral.ai/pricing' },
      },
    ],
    timelineSide:
      'The Timeline connects selected internal discussions, documents and tool activity to projects, tasks, decisions and their history. People and authorized agents retrieve the captured context and can add attributed handoffs. Compare a real internal decision and follow-up task, including the review and correction work each product needs.',
    whenCompetitorBetter:
      'Choose Achiral when its shared Chiro and personal-assistant workflows match your needs. Compare how your existing agents continue a project with Timeline’s shared memory, and verify the connected sources and controls you require. Review the assistant and memory model published on achiral.ai.',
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
