import { GRANOLA_WORKS_WITH } from '@/components/marketing/integrations/granola-content';

export const WORKS_WITH_SLUGS = [
  'linear',
  'jira',
  'notion',
  'hubspot',
  'attio',
  'pipedrive',
  'granola',
] as const;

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
      'If you are still proving the work record, you may not need Linear yet. Start with one Slack channel or Telegram group. Add Linear when issue movement should sit in the same chronology as the conversation.',
    whenAloneBetter:
      'Stay in Linear alone when issue tracking is the whole job: boards, cycles, assignees and workflow. The Timeline is the conversation and cross-tool record around that work, not a second issue tracker.',
    nativeConnector: true,
  },
  {
    slug: 'jira',
    route: '/integrations/jira',
    name: 'Jira',
    navLabel: 'Jira · Native capture planned',
    logo: '/connectors/jira.svg',
    status: 'coming-soon',
    statusLabel: 'Native capture planned',
    title: 'Keep your issue workflow in Jira.',
    summary:
      'Timeline can keep a conversation record alongside Jira. Native Jira capture is planned.',
    seoTitle: 'Jira and The Timeline',
    seoDescription:
      'Keep the conversations around Jira work in The Timeline. Native Jira capture is planned.',
    howItPlugsIn:
      'Connect the Slack channels, Telegram groups, email, or calls where your team discusses Jira work. Jira remains the source for its issues, sprints, and workflows.',
    today: 'Ask can cite captured discussions about Jira work.',
    later: 'Native Jira capture is planned. You can request the connection you need.',
    gettingStarted:
      'You may not need another integration. Start with a source that contains useful conversations about the work, such as a Slack channel or Telegram group.',
    whenAloneBetter:
      'Stay in Jira alone when Jira workflows, sprints and permissions are the system of record you need, and you do not need a conversation work record beside them.',
    nativeConnector: false,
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
      'When a linked page’s Launch date changes, review the proposed project due date in Timeline.',
    gettingStarted:
      'You may not need a whole database. Start with one project page and its launch date.',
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
  {
    slug: 'attio',
    route: '/integrations/attio',
    name: 'Attio',
    navLabel: 'Attio · Native capture planned',
    logo: '/connectors/attio.svg',
    status: 'coming-soon',
    statusLabel: 'Native capture planned',
    title: 'Keep Attio. Connect the context.',
    summary:
      'If Attio already holds people, companies and lists, keep it. The Timeline writes down what was said in Slack or Telegram, email and calls.',
    seoTitle: 'Attio and The Timeline',
    seoDescription:
      'Keep Attio as the CRM. The Timeline covers the conversation record from Slack, Telegram, email and calls. Native Attio capture is unavailable.',
    howItPlugsIn:
      'Today Attio does not sync into The Timeline. Conversation evidence still lands from Slack, Telegram, email and calls. Native people, company, list, note, task and pipeline-event ingest is planned.',
    today:
      'Send work to Timeline from Slack, Telegram, email and calls. Timeline does not sync Attio people, companies, lists or pipeline events.',
    later: 'Native Attio capture is planned. Timeline has no built-in Attio lookup.',
    gettingStarted:
      'You may not need Attio in Timeline yet. Start with the conversation record. Add a CRM connection later if Attio objects should join that chronology.',
    whenAloneBetter:
      'Stay in Attio alone when its data model is the CRM you need, and you do not need a cited conversation record beside it. The Timeline does not sync Attio today.',
    nativeConnector: false,
  },
  {
    slug: 'pipedrive',
    route: '/integrations/pipedrive',
    name: 'Pipedrive',
    navLabel: 'Pipedrive · Native capture planned',
    logo: '/connectors/pipedrive.svg',
    status: 'coming-soon',
    statusLabel: 'Native capture planned',
    title: 'Keep Pipedrive. Connect the context.',
    summary:
      'If Pipedrive already holds the pipeline, keep it. The Timeline writes down what was said in Slack or Telegram, email and calls.',
    seoTitle: 'Pipedrive and The Timeline',
    seoDescription:
      'Keep Pipedrive as the CRM. The Timeline covers the conversation record from Slack, Telegram, email and calls. Native Pipedrive capture is unavailable.',
    howItPlugsIn:
      'Today Pipedrive does not sync into The Timeline. Conversation evidence still lands from Slack, Telegram, email and calls. Native deal, person, organization, activity, note and pipeline-stage ingest is planned.',
    today:
      'Send work to Timeline from Slack, Telegram, email and calls. Timeline does not sync Pipedrive deals, people, organizations or activities.',
    later: 'Native Pipedrive capture is planned. Timeline has no built-in Pipedrive lookup.',
    gettingStarted:
      'You may not need Pipedrive in Timeline yet. Start with one Slack channel or Telegram group. Add a CRM connection later if pipeline stages should join that chronology.',
    whenAloneBetter:
      'Stay in Pipedrive alone when the sales pipeline is the whole job. The Timeline is the conversation record around that work, and it does not sync Pipedrive today.',
    nativeConnector: false,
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
