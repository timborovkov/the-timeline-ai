import { GRANOLA_WORKS_WITH } from '@/components/marketing/integrations/granola-content';

export const WORKS_WITH_SLUGS = ['linear', 'notion', 'hubspot', 'granola'] as const;

type WorksWithSlug = (typeof WORKS_WITH_SLUGS)[number];

type WorksWithStatus = 'native-sync' | 'coming-soon';

export interface WorksWithTool {
  slug: WorksWithSlug;
  route: `/integrations/${WorksWithSlug}`;
  name: string;
  navLabel: string;
  logo: `/connectors/${string}.svg`;
  status: WorksWithStatus;
  statusLabel: string;
  title: string;
  summary: string;
  seoTitle: string;
  seoDescription: string;
  howItPlugsIn: string;
  today: string;
  later: string;
  gettingStarted: string;
  whenAloneBetter: string;
  nativeConnector: boolean;
  reviewedOn?: `${number}-${number}-${number}`;
  availabilityNote?: string;
  setupSections?: readonly {
    id: string;
    title: string;
    body: string;
    steps?: readonly string[];
    links?: readonly { label: string; href: string }[];
  }[];
}

export function worksWithStatusHeadings(tool: Pick<WorksWithTool, 'name' | 'status'>): {
  today: string;
  later: string;
} {
  return tool.status === 'native-sync'
    ? { today: 'What Timeline captures', later: `What stays in ${tool.name}` }
    : { today: 'Without native capture', later: 'Native capture' };
}

export const WORKS_WITH_TOOLS: readonly WorksWithTool[] = [
  {
    slug: 'linear',
    route: '/integrations/linear',
    name: 'Linear',
    navLabel: 'Linear · Native sync',
    logo: '/connectors/linear.svg',
    status: 'native-sync',
    statusLabel: 'Native sync',
    title: 'Linear issues sit beside the conversation that moved them.',
    summary:
      'Choose which Linear teams belong in The Timeline. Selected issue updates become cited events next to Slack, Telegram, email and calls.',
    seoTitle: 'Linear integration for cited project history',
    seoDescription:
      'Sync Linear issues, comments, status, assignee, priority, and project changes into The Timeline for cited project updates and answers.',
    howItPlugsIn:
      'Connect Linear with a person-owned OAuth connection, share selected teams, and have a Timeline admin activate those sources. Issue, comment, status, assignee, priority and project changes from those teams become immutable Timeline events. Linear stays the place you create, assign and move work.',
    today:
      'Native Linear ingest is live for selected teams. Ask what blocked a project and inspect the Linear event beside the Slack thread or call that named it. Timeline does not create, edit, assign or reprioritize Linear issues through this sync.',
    later: 'Keep using Linear for issue workflow, boards, cycles and assignees.',
    gettingStarted:
      'Connect Linear, select a team, and ask an admin to activate its source. Add the project conversation to understand the context around issue changes.',
    whenAloneBetter:
      'Stay in Linear alone when issue tracking is the whole job: boards, cycles, assignees and workflow. The Timeline is the conversation and cross-tool record around that work, not a second issue tracker.',
    nativeConnector: true,
  },

  {
    slug: 'notion',
    route: '/integrations/notion',
    name: 'Notion',
    navLabel: 'Notion · Native sync',
    logo: '/connectors/notion.svg',
    status: 'native-sync',
    statusLabel: 'Native sync',
    title: 'See what changed in your Notion project pages.',
    summary: 'Capture selected pages and database rows alongside the conversations about them.',
    seoTitle: 'Notion page and database sync in The Timeline',
    seoDescription:
      'Bring selected Notion pages and database rows into Timeline as cited evidence.',
    howItPlugsIn:
      'Connect Notion, share pages or database sources, and have a team admin activate capture. Ask can cite the captured text and properties.',
    today:
      'Timeline captures the current text of selected pages and observes later changes. An admin can link an individual project page to its Timeline project.',
    later:
      'Keep editing page text, database properties and permissions in Notion. A linked project page can provide evidence for a proposed Timeline due-date change.',
    gettingStarted:
      'Start with one project page. Confirm its initial capture, make a change in Notion, and inspect the later captured version.',
    whenAloneBetter:
      'Stay in Notion alone when your team only needs to edit and organize the wiki.',
    nativeConnector: false,
  },
  {
    slug: 'hubspot',
    route: '/integrations/hubspot',
    name: 'HubSpot',
    navLabel: 'HubSpot · Native sync',
    logo: '/connectors/hubspot.svg',
    status: 'native-sync',
    statusLabel: 'Native sync',
    title: 'Follow HubSpot deals on your board.',
    summary: 'Import a selected deal pipeline and map stages to Timeline lanes.',
    seoTitle: 'HubSpot integration for one-way deal pipeline sync',
    seoDescription: 'Import selected deals and associated companies.',
    howItPlugsIn:
      'Connect HubSpot and share a pipeline. A team admin can preview and confirm a board import.',
    today: 'HubSpot pipeline changes can update a linked deal card in Timeline.',
    later: 'Keep managing the sales pipeline in HubSpot.',
    gettingStarted:
      'You may not need to import every pipeline. Start with the one your team reviews together.',
    whenAloneBetter: 'Stay in HubSpot alone when you only need to maintain the CRM pipeline.',
    nativeConnector: true,
  },

  GRANOLA_WORKS_WITH,
];

export const WORKS_WITH_PAGE_TOOLS = WORKS_WITH_TOOLS.filter((tool) => !tool.nativeConnector);

export function findWorksWithTool(slug: string): WorksWithTool | undefined {
  return WORKS_WITH_TOOLS.find((tool) => tool.slug === slug);
}

export function findWorksWithToolByRoute(route: string): WorksWithTool | undefined {
  return WORKS_WITH_TOOLS.find((tool) => tool.route === route);
}

export const NATIVE_WORKS_WITH_PAGES = WORKS_WITH_PAGE_TOOLS.filter(
  (tool) => tool.status === 'native-sync',
);
