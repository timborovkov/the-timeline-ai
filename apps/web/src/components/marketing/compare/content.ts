import type { MarketingMoreLink } from '@/components/marketing/editorial-more';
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
  /** Extra first-party hosts besides the competitor URL host, such as GitHub plus a hosted product. */
  citationHosts?: readonly string[];
  dates: PublicDocumentDates;
  factsReviewedOn: PublicIsoDate;
  facts: readonly CompareFact[];
  timelineSide: string;
  more?: MarketingMoreLink;
  whenCompetitorBetter: string;
}

export const COMPARE_ALTERNATIVES_PHRASE =
  'Day AI, Folk, Glean, Geekbot, Suda, MemoryCrow, Achiral, GBrain or Granola alternatives';

export const COMPARE_HUB = {
  route: COMPARE_HUB_ROUTE,
  dates: { modified: '2026-11-29', reviewed: '2026-11-29' },
  title: 'See how The Timeline sits next to other tools.',
  summary: `Looking for ${COMPARE_ALTERNATIVES_PHRASE}? Head-to-head pages cite each competitor's own site. Unverified claims are left out. How existing tools plug in lives under Integrations.`,
  seoTitle: 'Compare The Timeline',
  seoDescription: `Looking for ${COMPARE_ALTERNATIVES_PHRASE}? Compare each with The Timeline. Facts cite each company's own site.`,
} as const;

export const COMPARE_PAGES: readonly ComparePageContent[] = [
  {
    slug: 'the-timeline-vs-day-ai',
    dates: { modified: '2026-11-24', reviewed: '2026-11-24' },
    factsReviewedOn: '2026-11-06',
    route: '/compare/the-timeline-vs-day-ai',
    name: 'Day AI',
    navLabel: 'The Timeline vs Day AI',
    title: 'The Timeline vs Day AI',
    summary:
      'Day AI is a go-to-market context graph and agent control plane. The Timeline is a Day AI alternative only as a cited work record from Slack, Telegram, email and calls, not as a GTM control plane.',
    seoTitle: 'Day AI alternatives: The Timeline vs Day AI',
    seoDescription:
      'Looking for Day AI alternatives? Compare The Timeline vs Day AI. Day AI publishes a GTM context graph and agent control plane. The Timeline is a cited work record. Facts from day.ai.',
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
      'The Timeline captures selected Slack, Telegram, email and calls into a source-linked work record. Eligible updates apply under workspace policy, with a history of changes and a queue for decisions. It is not a GTM agent control plane and does not ship named agents in an org chart.',
    whenCompetitorBetter:
      'Choose Day AI when you want a go-to-market context graph and a roster of named agents that report to people on the sales, success or support team, with approval before outbound. That is the product Day AI publishes on day.ai.',
  },
  {
    slug: 'the-timeline-vs-folk',
    dates: { modified: '2026-11-24', reviewed: '2026-11-24' },
    factsReviewedOn: '2026-11-06',
    route: '/compare/the-timeline-vs-folk',
    name: 'Folk',
    navLabel: 'The Timeline vs Folk',
    title: 'The Timeline vs Folk',
    summary:
      'Folk is an AI CRM for the sales motion. The Timeline is a Folk alternative only as a cited work record from conversations, not as a prospecting CRM.',
    seoTitle: 'Folk alternatives: The Timeline vs Folk',
    seoDescription:
      'Looking for Folk alternatives? Compare The Timeline vs Folk. Folk publishes an AI CRM for the sales motion. The Timeline is a cited work record, not a prospecting CRM. Facts from folk.app.',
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
      'The Timeline can hold people, company and deal records that come from the conversation record, with an evidence-linked review queue for proposals. A selected HubSpot pipeline can sync to a Timeline board. Native capture from Attio and Pipedrive is unavailable. Timeline does not prospect, enrich leads, or record sales calls onto a CRM phone number.',
    whenCompetitorBetter:
      "Choose Folk when you want an AI CRM for the sales motion: prospecting, enrichment, multi-channel outreach and calls recorded on Folk's own number. That is the product Folk publishes on folk.app.",
  },
  {
    slug: 'the-timeline-vs-glean',
    dates: { modified: '2026-11-06', reviewed: '2026-11-06' },
    factsReviewedOn: '2026-11-06',
    route: '/compare/the-timeline-vs-glean',
    name: 'Glean',
    navLabel: 'The Timeline vs Glean',
    title: 'The Timeline vs Glean',
    summary:
      'Glean is enterprise AI over company knowledge at scale. The Timeline is a Glean alternative only as a deliberate work record from the conversations and tools you choose to capture, not as search across hundreds of apps.',
    seoTitle: 'Glean alternatives: The Timeline vs Glean',
    seoDescription:
      'Looking for Glean alternatives? Compare The Timeline vs Glean. Glean publishes enterprise AI over company knowledge. The Timeline is a cited work record from selected conversations. Facts from glean.com.',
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
      "The Timeline syncs selected sources you activate (Slack channels, Linear teams, GitHub repositories, and the other native connectors), plus first-party capture from Telegram, email, calls and webhooks. It is not an enterprise search layer across hundreds of apps, and it does not claim Glean's connector count or compliance marks.",
    whenCompetitorBetter:
      'Choose Glean when you need enterprise AI over company knowledge at scale, with permission-aware answers across the tools Glean lists and the controls Glean Protect describes. That is the product Glean publishes on glean.com.',
  },
  {
    slug: 'the-timeline-vs-geekbot',
    dates: { modified: '2026-11-06', reviewed: '2026-11-06' },
    factsReviewedOn: '2026-11-06',
    route: '/compare/the-timeline-vs-geekbot',
    name: 'Geekbot',
    navLabel: 'The Timeline vs Geekbot',
    title: 'The Timeline vs Geekbot',
    summary:
      'Geekbot runs async standups, polls and surveys in Slack and Microsoft Teams. The Timeline is a Geekbot alternative that writes down what was already said, then answers from that record, rather than running standup questionnaires.',
    seoTitle: 'Geekbot alternatives: The Timeline vs Geekbot',
    seoDescription:
      'Looking for Geekbot alternatives? Compare The Timeline vs Geekbot. Geekbot publishes async standups, polls and surveys in Slack and Teams. The Timeline is a cited work record. Facts from geekbot.com.',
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
      'The Timeline records selected Slack channels, Telegram groups, forwarded email and calls. It can send a daily update from that record. It does not run standup questionnaires, polls or surveys inside Slack or Microsoft Teams, and it does not offer Microsoft Teams chat capture.',
    whenCompetitorBetter:
      'Choose Geekbot when you want a bot to run async standups, polls and surveys in Slack or Microsoft Teams. That is the product Geekbot publishes on geekbot.com.',
  },
  {
    slug: 'the-timeline-vs-suda',
    dates: { modified: '2026-11-24', reviewed: '2026-11-24' },
    factsReviewedOn: '2026-11-06',
    route: '/compare/the-timeline-vs-suda',
    name: 'Suda',
    navLabel: 'The Timeline vs Suda',
    title: 'The Timeline vs Suda',
    summary:
      'Suda publishes a company brain: a permissioned context graph from tools such as Notion, Slack and Linear that people and AI agents query over MCP. The Timeline is a Suda alternative only as a cited work record from Slack, Telegram, email and calls, with cited answers and a review queue, not as a 700-source context graph.',
    seoTitle: 'Suda alternatives: The Timeline vs Suda',
    seoDescription:
      'Looking for Suda alternatives? Compare The Timeline vs Suda. Suda publishes a permissioned company-brain context graph for people and AI agents. The Timeline is a cited work record. Facts from suda.so.',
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
      'The Timeline is a cited work record from selected Slack, Telegram, email and calls, with the source on every line. People Ask in the product or Slack. Agents read that record over MCP and contribute notes through timeline.remember. It is not a 700-source context graph for any MCP client.',
    more: { href: '/guides/what-is-a-company-brain', label: 'What is a company brain' },
    whenCompetitorBetter:
      'Choose Suda when you want context infrastructure that feeds the agents already in your stack over MCP, with a graph that retires stale facts and that people can also query, including from Slack. That is the product Suda publishes on suda.so.',
  },
  {
    slug: 'the-timeline-vs-memorycrow',
    dates: { modified: '2026-11-24', reviewed: '2026-11-24' },
    factsReviewedOn: '2026-11-06',
    route: '/compare/the-timeline-vs-memorycrow',
    name: 'MemoryCrow',
    navLabel: 'The Timeline vs MemoryCrow',
    title: 'The Timeline vs MemoryCrow',
    summary:
      'MemoryCrow is a permission-safe memory layer: Claude, ChatGPT, Cursor and MCP clients recall current, cited answers only from sources the asker can see. The Timeline is a MemoryCrow alternative only as a dated work record of decisions, promises and handoffs from chat-led work, with a daily update and a review queue, not as a memory layer whose main job is recall inside those AI clients.',
    seoTitle: 'MemoryCrow alternatives: The Timeline vs MemoryCrow',
    seoDescription:
      'Looking for MemoryCrow alternatives? Compare The Timeline vs MemoryCrow. MemoryCrow publishes a permission-safe memory layer for Claude, ChatGPT, Cursor and MCP. The Timeline is a cited work record. Facts from memorycrow.com.',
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
      'The Timeline keeps a chronology of who said what, when, with sources, from selected Slack channels, Telegram groups, forwarded email and calls. People ask with citations, read a daily workspace update, and use the history and Approvals to see what changed or needs a decision. Agents read the same cited record over MCP and can add notes. It is not a memory layer whose primary surface is recall inside Claude, ChatGPT or Cursor.',
    whenCompetitorBetter:
      'Choose MemoryCrow when you mainly need trusted recall inside the AI tools the team already uses, with answers scoped to the asker and abstention when proof is missing. That is the product MemoryCrow publishes on memorycrow.com.',
  },
  {
    slug: 'the-timeline-vs-achiral',
    dates: { modified: '2026-11-24', reviewed: '2026-11-24' },
    factsReviewedOn: '2026-11-06',
    route: '/compare/the-timeline-vs-achiral',
    name: 'Achiral',
    navLabel: 'The Timeline vs Achiral',
    title: 'The Timeline vs Achiral',
    summary:
      'Achiral publishes ACT-R-inspired emergent memory for teams of people and agents, with org-wide Chiro, personal assistants, and human confirmation before a memory becomes durable. The Timeline is an Achiral alternative only as a cited work record from Slack, Telegram, email and calls, not as an emergent-memory platform of personal assistants and Chiro.',
    seoTitle: 'Achiral alternatives: The Timeline vs Achiral',
    seoDescription:
      'Looking for Achiral alternatives? Compare The Timeline vs Achiral. Achiral publishes ACT-R-inspired emergent memory for people and agents, with Chiro and personal assistants. The Timeline is a cited work record. Facts from achiral.ai.',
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
      'The Timeline builds a cited chronology of decisions, promises and handoffs from Slack, Telegram, email, calls and docs. People ask with citations and review changes that need a decision. Eligible routine changes apply under workspace policy and appear in history. Agents read and contribute to that same record through MCP, remember, email or webhook. It is not an emergent-memory platform of personal executive assistants plus org-wide Chiro, and it does not model memory as ACT-R decay and activation.',
    whenCompetitorBetter:
      'Choose Achiral when you want organic org memory plus collaborative assistants (shared Chiro and a personal assistant per member), a decay and activation lifecycle, and connectors across Slack, Teams, Notion, HubSpot and more. That is the product Achiral publishes on achiral.ai.',
  },
  {
    slug: 'the-timeline-vs-gbrain',
    dates: { modified: '2026-11-29', reviewed: '2026-11-29' },
    factsReviewedOn: '2026-11-29',
    route: '/compare/the-timeline-vs-gbrain',
    name: 'GBrain',
    navLabel: 'The Timeline vs GBrain',
    title: 'The Timeline vs GBrain',
    summary:
      'GBrain is an open-source Markdown company brain that agents search before they answer, with optional hosted gbrain.io. The Timeline is a GBrain alternative only as a cited work record from Slack, Telegram, email, calls, Notion and HubSpot, with sources and Approvals, not as a self-hosted facts.md folder.',
    seoTitle: 'GBrain alternatives: The Timeline vs GBrain',
    seoDescription:
      'Looking for GBrain alternatives? Compare The Timeline vs GBrain. GBrain publishes a Markdown company brain agents search before they answer. The Timeline is a cited work record. Facts from github.com/garrytan/gbrain and gbrain.io.',
    competitorUrl: 'https://github.com/garrytan/gbrain',
    citationHosts: ['gbrain.io'],
    facts: [
      {
        claim:
          'GBrain describes itself as one brain for you and your company, read by every agent you use. Put notes and company docs in one place: a facts page, a decisions log, and call transcripts. Claude Code, Codex and other agents look there before they answer.',
        source: { href: 'https://github.com/garrytan/gbrain', label: 'github.com/garrytan/gbrain' },
      },
      {
        claim:
          'GBrain is MIT-licensed and free to self-host, and it starts with no API keys. gbrain.io is optional paid hosting.',
        source: { href: 'https://github.com/garrytan/gbrain', label: 'github.com/garrytan/gbrain' },
      },
      {
        claim:
          'You point GBrain at Markdown folders: facts.md for numbers and statements agents may repeat, decisions.md for each decision with its date, reason and who made it, and call transcripts saved as .md files. Then you run gbrain sync --all after edits.',
        source: { href: 'https://github.com/garrytan/gbrain', label: 'github.com/garrytan/gbrain' },
      },
      {
        claim:
          'GBrain says it is not a data warehouse or analytics store, and to keep ads, analytics, CRM and payment data in the warehouse and connect the agent separately.',
        source: { href: 'https://github.com/garrytan/gbrain', label: 'github.com/garrytan/gbrain' },
      },
      {
        claim:
          'The company-brain tutorial describes shared institutional memory with each person seeing only what they are allowed to see, including per-user OAuth scoping. It also presents gbrain.io as hosted GBrain: one brain the whole team prompts together, accounts connected once with a permission level for each AI, and pricing per workspace rather than per person.',
        source: {
          href: 'https://github.com/garrytan/gbrain/blob/master/docs/tutorials/company-brain.md',
          label: 'github.com/garrytan/gbrain company-brain tutorial',
        },
      },
      {
        claim:
          "gbrain.io describes the hosted product as the whole team's memory, skills and accounts, in every AI the team uses: one memory in the AI each person already uses, as plain files the team owns.",
        source: { href: 'https://gbrain.io', label: 'gbrain.io' },
      },
    ],
    timelineSide:
      'The Timeline captures selected Slack, Telegram, email, calls, Notion pages and HubSpot pipeline changes as the work happens, then keeps objects current with sources and Approvals. It does not ask the team to maintain Markdown folders as the source of truth, and it is not a self-hosted Claude Code or Codex plugin.',
    more: { href: '/guides/what-is-a-company-brain', label: 'What is a company brain' },
    whenCompetitorBetter:
      'Choose GBrain when you want a Markdown company brain you can self-host, or the hosted gbrain.io product that puts one team memory inside the AI each person already uses, and you are willing to write and keep those files current. That is the product documented on github.com/garrytan/gbrain.',
  },
  {
    slug: 'the-timeline-vs-granola',
    dates: { modified: '2026-11-29', reviewed: '2026-11-29' },
    factsReviewedOn: '2026-11-29',
    route: '/compare/the-timeline-vs-granola',
    name: 'Granola',
    navLabel: 'The Timeline vs Granola',
    title: 'The Timeline vs Granola',
    summary:
      'Granola is an AI notepad for back-to-back meetings: notes, transcripts and action items from calls, without a meeting bot. The Timeline is a Granola alternative only as a cited work record that stays current from Slack, Telegram, email, calls, Notion and HubSpot, with sources and Approvals, not as a meeting notepad.',
    seoTitle: 'Granola alternatives: The Timeline vs Granola',
    seoDescription:
      'Looking for Granola alternatives? Compare The Timeline vs Granola. Granola publishes an AI notepad for meeting notes and transcripts from calls. The Timeline is a cited work record from Slack, Telegram, email, calls, Notion and HubSpot. Facts from granola.ai.',
    competitorUrl: 'https://www.granola.ai',
    facts: [
      {
        claim:
          'Granola describes itself as the AI notepad for back-to-back meetings: notes, actions and memory, without a meeting bot. It uses computer audio so it does not invite a bot, and it works with Zoom, Google Meet, Teams and other meeting apps.',
        source: { href: 'https://www.granola.ai', label: 'granola.ai' },
      },
      {
        claim:
          'Granola syncs with the calendar and prepares a Brief before every external meeting. After the meeting, notes, action items and follow-ups are ready. Notes are private by default and can be shared.',
        source: { href: 'https://www.granola.ai', label: 'granola.ai' },
      },
      {
        claim:
          'Granola publishes an MCP connector so AI apps can use meeting notes without copy-pasting transcripts.',
        source: { href: 'https://www.granola.ai', label: 'granola.ai' },
      },
      {
        claim:
          'Granola publishes Basic at $0 per user per month with 30-day meeting history; Business at $14 per user per month with unlimited history, advanced integrations with Attio, Notion, HubSpot, Affinity and Zapier, MCP in apps, and API access; and Enterprise at $35 per user per month with SSO, org-wide admin controls, and HIPAA-compliant workspaces. Slack integrations are included on every plan. Granola states it is SOC 2 Type II certified on every plan.',
        source: { href: 'https://www.granola.ai/pricing', label: 'granola.ai/pricing' },
      },
    ],
    timelineSide:
      "The Timeline keeps a team's whole work record current from selected Slack, Telegram, email, calls, Notion pages and HubSpot pipeline changes, with sources on every line and Approvals for proposed canonical writes. Meeting capture is one source among those, not the product. It is not an AI notepad that transcribes device audio in Zoom, Google Meet or Teams without inviting a meeting bot.",
    more: { href: '/guides/what-is-a-company-brain', label: 'What is a company brain' },
    whenCompetitorBetter:
      'Choose Granola when you want an AI notepad for back-to-back meetings that transcribes from device audio without inviting a meeting bot, with calendar briefs, notes and action items after the call. That is the product Granola publishes on granola.ai.',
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
