import type { WorksWithTool } from '@/components/marketing/integrations/works-with-content';

export const GRANOLA_WORKS_WITH: WorksWithTool = {
  slug: 'granola',
  route: '/integrations/granola',
  name: 'Granola',
  navLabel: 'Granola · Native capture in validation',
  logo: '/connectors/granola.svg',
  status: 'coming-soon',
  statusLabel: 'Native capture in validation',
  title: 'Keep your meeting notes connected to what happens next.',
  summary:
    'Keep taking notes in Granola. Bring selected meeting context into the same work record as your conversations, projects and delivery updates.',
  seoTitle: 'Granola integration: setup, sharing and capture limits',
  seoDescription:
    'Preview Granola meeting capture in The Timeline: API-key setup, selected folders, summaries, transcripts, team sharing and retained history. Not generally available yet.',
  howItPlugsIn:
    'A customer meeting can explain why a project changed. With Granola capture enabled, Ask can put that meeting summary beside the Slack discussion and GitHub change, with links to the captured sources. Ask “What did we promise the customer, and what has shipped since?” Granola remains where you take, edit and organize meeting notes.',
  today:
    'Native Granola capture is being validated and is not generally available yet. You can upload meeting notes or text transcripts you are allowed to share as documents today.',
  later:
    'The integration uses a Granola API key to capture selected folders. Timeline manages webhook notifications and checks for missed updates. It does not edit or delete notes in Granola.',
  gettingStarted:
    'You may not need every meeting in the team record. Start with a dedicated customer or project folder, review its summaries, and share only the context your team needs.',
  whenAloneBetter:
    'Stay in Granola alone when meeting preparation, notes and follow-ups cover what you need. Add Timeline when you need to connect those conversations to work in other tools.',
  nativeConnector: false,
  reviewedOn: '2026-11-29',
  availabilityNote:
    'Not generally available yet. The steps below apply only where Granola capture has been enabled for validation.',
  setupSections: [
    {
      id: 'setup',
      title: 'Connect Granola and choose folders.',
      body: 'Granola API access requires Business or Enterprise. Your Granola administrator can restrict API access, scopes and transcripts. You need an API key; there is no OAuth app to register and no MCP connection to configure for this capture.',
      steps: [
        'In Granola, open Settings → Connectors → API keys to create a personal key with note access. Workspace admins can instead use Settings → Connectors → Workspace API keys and choose All spaces or selected spaces. Notes by ID keys cannot support folder discovery.',
        'In Timeline, open Connections → Sources, choose Granola and paste the key. Select Personal key or Workspace key. For a personal key, match the access scopes enabled in Granola.',
        'Choose the folders to share. Their subfolders are included. Review the team-sharing confirmation and choose Last 30 days or New notes only.',
        'A Timeline workspace admin reviews and activates the shared folders. Connecting the key alone does not start capture.',
      ],
      links: [{ label: 'Granola API and key setup', href: 'https://docs.granola.ai/introduction' }],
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
      links: [{ label: 'Granola webhook documentation', href: 'https://docs.granola.ai/webhooks' }],
    },
    {
      id: 'manage',
      title: 'Replace a key, stop capture or request deletion.',
      body: 'Use Replace key on your Granola connection when credentials change. Capture pauses in workspaces using that connection until sources are reviewed and activated again. Removing a folder or disconnecting stops future capture; it does not erase captured history. Deleting a note or changing access in Granola does not erase Timeline’s copies either. If Timeline reports that old webhooks could not be removed, remove the obsolete Timeline endpoints in Granola’s webhook settings. For deletion of captured evidence, contact support.',
      links: [{ label: 'Request deletion through support', href: '/help/support' }],
    },
  ],
};
