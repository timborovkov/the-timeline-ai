export const WORKS_WITH_SLUGS = ['notion', 'granola'] as const;

type WorksWithSlug = (typeof WORKS_WITH_SLUGS)[number];

type WorksWithStatus = 'native-sync';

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
  reviewedOn?: `${number}-${number}-${number}`;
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
  return { today: 'What Timeline captures', later: `What stays in ${tool.name}` };
}

export const WORKS_WITH_TOOLS: readonly WorksWithTool[] = [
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
  },
  {
    slug: 'granola',
    route: '/integrations/granola',
    name: 'Granola',
    navLabel: 'Granola · Native sync',
    logo: '/connectors/granola.svg',
    status: 'native-sync',
    statusLabel: 'Native sync',
    title: 'Keep your meeting notes connected to what happens next.',
    summary:
      'Keep taking notes in Granola. Bring selected meeting context into the same work record as your conversations, projects and delivery updates.',
    seoTitle: 'Granola integration: setup, sharing and capture limits',
    seoDescription:
      'Connect Granola to The Timeline: API-key setup, selected folders, summaries, transcripts, team sharing and retained history.',
    howItPlugsIn:
      'A customer meeting can explain why a project changed. Ask can put that meeting summary beside the Slack discussion and GitHub change, with links to the captured sources. Ask “What did we promise the customer, and what has shipped since?” Granola remains where you take, edit and organize meeting notes.',
    today:
      'Capture summaries and available transcripts from selected Granola folders, including their descendants. Ask about commitments alongside the discussions and delivery work that follow.',
    later:
      'Keep taking, editing and organizing meeting notes in Granola. Timeline captures selected content without editing or deleting the original notes.',
    gettingStarted:
      'You may not need every meeting in the team record. Start with a dedicated customer or project folder, review its summaries, and share only the context your team needs.',
    whenAloneBetter:
      'Stay in Granola alone when meeting preparation, notes and follow-ups cover what you need. Add Timeline when you need to connect those conversations to work in other tools.',
    reviewedOn: '2026-11-30',
    setupSections: [
      {
        id: 'setup',
        title: 'Connect Granola and choose folders.',
        body: 'Granola API access requires Business or Enterprise. Your Granola administrator can restrict API access, scopes and transcripts. You need an API key; there is no OAuth app to register and no MCP connection to configure for this capture.',
        steps: [
          'In Granola, open Settings → Connectors → API keys to create a personal key with note access. Workspace admins can instead use Settings → Connectors → Workspace API keys and choose All spaces or selected spaces. For workspace keys, enable Integrations → Granola API → Allow access with a workspace API key in each target space. Notes by ID keys cannot support folder discovery.',
          'In Timeline, open Connections → Sources, choose Granola and paste the key. Select Personal key or Workspace key. For a personal key, match the access scopes enabled in Granola.',
          'Choose the folders to share. Their subfolders are included. Review the team-sharing confirmation and choose Last 30 days or New notes only.',
          'A Timeline workspace admin reviews and activates the shared folders. Connecting the key alone does not start capture.',
        ],
        links: [
          { label: 'Granola API and key setup', href: 'https://docs.granola.ai/introduction' },
          {
            label: 'Walkthrough: Granola notes alongside Slack, email and delivery work',
            href: '/guides/granola-meeting-notes-with-slack-email-and-project-updates',
          },
        ],
      },
      {
        id: 'sharing',
        title: 'Know what your team will see.',
        body: 'Selected summaries and available transcripts are copied into Timeline as team-visible evidence with links back to Granola. Summaries are labelled as generated or edited material, separately from transcripts. The separate private-note fields and attachments are excluded, but Granola summaries can include information from your private notes. Review summaries before sharing their folders and make sure you have permission to share the meeting content with your team.',
        links: [{ label: 'Security and privacy', href: '/trust' }],
      },
      {
        id: 'history',
        title: 'Choose where history starts.',
        body: 'Last 30 days and New notes only use the note’s creation date in Granola, measured when an admin activates capture. Already active folders keep their original cutoff. Granola only exposes notes with generated summaries through its API. A missing or restricted transcript produces summary-only capture; this integration does not import recordings or attachments.',
      },
      {
        id: 'webhooks',
        title: 'Updates arrive without manual webhook setup.',
        body: 'After activation, Timeline registers and maintains the Granola webhooks for your selected folders. You do not paste a callback URL or signing secret. Notifications prompt Timeline to fetch the current note; periodic checks recover missed updates. This is one-way capture, so keep editing notes in Granola.',
        links: [
          { label: 'Granola webhook documentation', href: 'https://docs.granola.ai/webhooks' },
        ],
      },
      {
        id: 'manage',
        title: 'Replace a key, stop capture or request deletion.',
        body: 'Use Replace key on your Granola connection when credentials change. Capture pauses in workspaces using that connection until sources are reviewed and activated again. Removing a folder or disconnecting stops future capture; it does not erase captured history. Deleting a note or changing access in Granola does not erase Timeline’s copies either. If Timeline reports that old webhooks could not be removed, remove the obsolete Timeline endpoints in Granola’s webhook settings. For deletion of captured evidence, contact support.',
        links: [{ label: 'Request deletion through support', href: '/help/support' }],
      },
    ],
  },
];

export function findWorksWithTool(slug: string): WorksWithTool | undefined {
  return WORKS_WITH_TOOLS.find((tool) => tool.slug === slug);
}
