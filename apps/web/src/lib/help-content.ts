import {
  Bot,
  Boxes,
  ClipboardList,
  FolderOpen,
  Inbox,
  KanbanSquare,
  LifeBuoy,
  PlugZap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

import { CONNECTORS } from '@/components/marketing/integrations/connector-content';
import { PUBLIC_PRICING } from '@/lib/public-pricing';

type HelpSlug =
  | 'capture'
  | 'work'
  | 'documents'
  | 'boards'
  | 'integrations'
  | 'agents'
  | 'objects'
  | 'billing'
  | 'slack'
  | 'telegram'
  | 'updates'
  | 'capture-limits';

interface HelpLink {
  href: string;
  label: string;
  signedOutLabel?: string;
}

interface HelpSection {
  id?: string;
  title: string;
  body: string;
  items?: string[];
  appLink?: HelpLink;
  resourceLinks?: HelpLink[];
}

interface HelpPage {
  slug: HelpSlug;
  title: string;
  description: string;
  icon: LucideIcon;
  sections: HelpSection[];
  related: HelpSlug[];
  updatedAt?: `${number}-${number}-${number}`;
  /** Rendered by the agent install guide, which also supplies search text and llms sections. */
  agentInstallGuide?: true;
}

export const HELP_PAGES: HelpPage[] = [
  {
    slug: 'billing',
    title: 'Billing and spending limits',
    description: 'Understand Free, Team, Included usage, and payment settings.',
    related: ['capture', 'integrations'],
    updatedAt: '2026-11-29',
    sections: [
      {
        title: 'Choose your workspace plan',
        body: `Free allows up to ${PUBLIC_PRICING.freeMembersWord} full members with no card. Team is ${PUBLIC_PRICING.teamSeatPrice} per full member per month in USD, starting with one member. Taxes are calculated at checkout. Restricted guests do not use paid seats or add Included usage.`,
        items: [
          'An owner or admin can choose Team in Billing. Wait for Billing to confirm activation after checkout.',
          'New seats and the usage they add are prorated. Removing a full member stops their access immediately. The seat remains reusable until renewal.',
        ],
        appLink: {
          href: '/app/team?section=billing',
          label: 'Open Billing',
        },
      },
      {
        title: 'Understand Included usage',
        body: `Free includes ${PUBLIC_PRICING.freeIncludedUsage} of shared monthly usage at internal rates. On Team each paid seat contributes ${PUBLIC_PRICING.teamIncludedUsagePerSeat} to the shared pool. AI consumes ${PUBLIC_PRICING.aiCostMultiplierWord} reported model cost, including background work. Timeline’s meeting bot consumes ${PUBLIC_PRICING.meetingBotPerMinuteWords} per minute, including joining and waiting. Importing Granola notes has no meeting-bot per-minute charge; AI analysis still uses the shared allowance.`,
        items: [
          'Ordinary ingestion and storage are bundled. File sizes, storage, source volume and processing concurrency still have fair-use limits.',
          'When Included usage runs out, new AI processing and native capture pause. Your existing records remain accessible.',
          'Owners and admins can enable additional spending on Team by setting a monthly cap. Seat charges and tax are outside the cap.',
        ],
        appLink: {
          href: '/app/usage',
          label: 'Review Usage',
        },
      },
      {
        title: 'Invoices, payment changes and cancellation',
        body: 'Open Manage payment in Billing to use the payment provider’s customer portal. Review its confirmation for the effective cancellation date and any outstanding charges. Disconnecting a source or deleting individual data is not a billing cancellation. Disabling a team or requesting permanent team deletion stops new usage accrual and requests cancellation of renewal; restoration does not silently resume renewal. Fees and consumed usage are generally non-refundable, except where law requires otherwise or a refund is agreed. Report suspected billing errors with the workspace and invoice reference; mandatory consumer rights remain unaffected.',
        items: [
          'Check the active workspace before opening its payment portal.',
          'Use the portal to review invoices, payment details and available subscription actions.',
          'Return to Billing and verify the updated subscription state. If the portal does not offer the action you need or the state does not update, contact support.',
        ],
        appLink: {
          href: '/help/support',
          label: 'Contact billing support',
        },
      },
    ],
    icon: LifeBuoy,
  },
  {
    slug: 'capture',
    title: 'Get your first useful answer',
    description:
      'Connect one internal source or add a project document, then recover a decision and check its evidence.',
    related: ['work', 'integrations'],
    updatedAt: '2026-12-08',
    sections: [
      {
        title: 'Get your first cited answer',
        body: 'Start with one source you are allowed to share. You do not need to connect every tool or invite teammates.',
        items: [
          'Connect one internal project source, such as a Slack channel, or upload an existing brief in Documents. A short project note is another way to try capture.',
          'Choose who can see it before saving and wait for processing. If a document fails, check the file format and ask a workspace admin to inspect Job recovery.',
          'Open Ask with a question the source can answer: “Why did we choose this approach, and what remains open?”',
          'Open the answer’s citation and check that it supports the claim. If no evidence is found, check source visibility and processing before adding more connections.',
          'A note or uploaded document can provide starting context after processing. Connected sources contribute their supported history and future activity; check each source’s coverage.',
        ],
        appLink: {
          href: '/app',
          label: 'Start on Home',
        },
      },
      {
        title: 'What gets captured',
        body: 'Timeline preserves selected notes and source records as events, extracts facts, and can propose changes to objects or tasks. Every searchable citation stays linked to the captured source.',
        items: [
          'Text notes and audio uploads from the web app.',
          'Slack and Telegram messages, files, and voice memos from linked spaces.',
          'Configured Slack channels and linked Telegram groups capture subsequent activity within their scope. Plain-text questions in a direct chat ask the agent. Use explicit capture to add a note.',
          'Forwarded, CCed, or BCCed email sent to your team address.',
          'Selected Granola folders contribute summaries and available transcripts. You can also invite Timeline’s meeting bot to supported calls or upload existing notes and text transcripts.',
          'Document uploads that become searchable chunks after extraction.',
        ],
        appLink: {
          href: '/app/timeline',
          label: 'Open timeline capture',
        },
      },
      {
        title: 'Connections, sources and evidence',
        body: 'A connection authorizes access to a provider account. A source is the channel, project, folder or other resource selected for capture. Captured records become evidence that Ask can cite after processing. Connecting an account alone does not import everything.',
        items: [
          'Check source selection and team visibility before activating capture.',
          'Timeline’s stored record is separate from the original tool; disconnecting does not erase earlier captures.',
          'Eligible proposals can apply under workspace policy. Open the record history to see applied changes and Approvals for changes that need a decision.',
        ],
      },
      {
        title: 'How answers handle newer and conflicting evidence',
        body: 'Ask balances relevance with freshness across Telegram and Slack conversations, email, meetings, notes, website captures, integrations, and documents. Newer evidence can rank higher, but newer does not mean correct or approved.',
        items: [
          'If an older email says Thursday and a later Telegram reply says “actually, Friday”, inspect the conversation and both citations. Ask distinguishes the current record from a pending proposal to change it.',
          'A pending proposal does not change the accepted record. Review its sources and accept, revise, or reject it in Approvals.',
          'An undated file uploaded today gets a smaller freshness boost. Its upload date does not prove its contents are new. Website capture dates likewise describe when a page was observed.',
          'Historical questions use the requested period. Questions about a particular source describe what that source says.',
          'Search is bounded and only includes evidence you can access. Linked or retrieved disagreements can be surfaced; absence of a warning does not mean every source agrees. Ask discloses unavailable context when a retrieval adapter fails.',
        ],
        resourceLinks: [
          {
            href: '/help/work',
            label: 'Review changes in Work',
          },
        ],
      },
      {
        title: 'Good capture habits',
        body: 'Use the surface that is closest to the work. A rough voice memo beats a polished recap that never gets written.',
        items: [
          'Name the people, companies, projects, or deals involved.',
          'Add the next step if there is one.',
          'Keep private notes private at capture time when they are not for the whole team.',
        ],
      },
    ],
    icon: Inbox,
  },
  {
    slug: 'work',
    updatedAt: '2026-12-08',
    title: 'Find and follow the work',
    description:
      'Open tasks, projects and their history, review proposed changes, or ask about the next step.',
    related: ['capture', 'objects', 'boards'],
    sections: [
      {
        title: 'What Work is',
        body: 'Work is the operating surface The Timeline keeps current from captured evidence. The daily update, on-demand updates and handoffs are generated from the current work state with citations. It brings tasks, boards, objects, comments, updates and handoffs together without asking teammates to maintain a separate tracker.',
        items: [
          'Open Work to find tasks assigned to you and work that needs attention.',
          'Open a task or object to inspect its source evidence before changing status, owner or due date.',
          'Pin frequently used objects, boards or documents so you can return to them from Home.',
          'Open Approvals for changes that need a decision. Accept supported changes or reject unsupported suggestions.',
          'Work → Updates lets you manage schedules and opens Update history. On Home, the Workspace brief summarizes recent timeline activity.',
          'Use Ask about a specific project or decision. Check its citations before sharing the answer.',
        ],
        appLink: {
          href: '/app/work',
          label: 'Open Work',
        },
      },
      {
        title: 'See scheduled work in Calendar',
        body: 'Calendar brings together scheduled events and accepted task or follow-up deadlines. A task can also have a planned work day. That date stays on the task and does not put an event on the calendar.',
        appLink: {
          href: '/app/calendar',
          label: 'Open Calendar',
        },
      },
      {
        title: 'How it stays current',
        resourceLinks: [
          {
            href: '/help/capture',
            label: 'How answers handle newer and conflicting evidence',
          },
        ],
        body: 'Timeline uses captured evidence to propose changes. Eligible routine changes apply automatically by default and appear in the record history. Workspace policy determines which changes need review.',
        items: [
          'Raw events stay intact; summaries can change without rewriting source evidence.',
          'Newer explicit evidence can update an earlier manually set default when policy and field rules allow. Replaying older activity does not roll the record back.',
          'Use manual edits for judgment, not for retyping what already happened.',
        ],
      },
    ],
    icon: ClipboardList,
  },
  {
    slug: 'documents',
    updatedAt: '2026-11-29',
    title: 'Upload and manage documents',
    description:
      'Upload, search, and cite documents. Review retained versions alongside the work history.',
    related: ['capture', 'work'],
    sections: [
      {
        title: 'How the drive works',
        resourceLinks: [
          {
            href: '/help/capture',
            label: 'Freshness, source dates, and conflicting evidence',
          },
        ],
        body: 'The document drive stores originals and versions while extracted text feeds the same search and agent citation system as events.',
        items: [
          'Folders keep documents browsable without hiding them from search.',
          'Every upload creates a version, so old files stay inspectable.',
          'Agent answers cite document passages back to the source version.',
        ],
        appLink: {
          href: '/app/documents',
          label: 'Open document drive',
        },
      },
      {
        title: 'Visibility',
        body: 'Document visibility follows the same team, private, or specific-user model as timeline events.',
        items: [
          'Team documents are visible to all members.',
          'Private documents stay visible only to the uploader.',
          'Restricted documents are visible only to selected users.',
        ],
      },
      {
        title: 'Check processing before asking',
        body: 'Upload a document in Documents and wait for extraction to finish. Searchable text becomes available after processing, not merely after the file arrives.',
        items: [
          'If extraction fails, inspect the document’s status and ask a workspace admin to check Job recovery. For persistent failures, contact support with the document name and error, not its private contents.',
        ],
        appLink: {
          href: '/app/documents',
          label: 'Open Documents',
        },
      },
      {
        title: 'Keep versions together',
        body: 'Open a document to inspect its retained versions and download the original file. Uploading another file creates a separate document, so check which reference you want the team to use.',
      },
      {
        title: 'Uploaded files and Drive capture',
        body: 'Uploads are documents you deliberately add. The Google Drive connection captures selected relevant changes and the latest extracted text; it is not an archive of every earlier file version.',
      },
      {
        title: 'Remove a document',
        body: 'Use the document’s delete action to remove it from active use. For permanent deletion requests or wider workspace deletion, contact support. Disconnecting a source does not erase previously captured content.',
      },
    ],
    icon: FolderOpen,
  },
  {
    slug: 'boards',
    title: 'Boards',
    description:
      'See tasks and other records as a board or list, with links back to their context.',
    related: ['work', 'objects'],
    sections: [
      {
        title: 'What boards show',
        body: 'Boards are part of Work. They do not create a second task system; they organize the same people, companies, deals, projects, and tasks that appear in objects, search, and answers.',
        items: [
          'Kanban boards group explicit board items by board-owned lanes.',
          'List views help scan responsible people, due dates, priority, and next steps in compact rows.',
          'Templates help create pipelines, task boards, catalogs, and custom boards.',
        ],
        appLink: {
          href: '/app/boards',
          label: 'Open boards',
        },
      },
      {
        title: 'Keep the work current',
        body: 'Eligible routine record changes apply under workspace policy and appear in history. Changes that need a decision wait in Approvals.',
      },
      {
        title: 'Board lanes and synced status',
        body: 'A board organizes the same records you see elsewhere in Work. For an imported record, a provider may own its status. Change that status in the source tool; moving a card is not a general write-back to the provider.',
        items: [
          'An admin can preview a supported import and map provider states to board lanes.',
          'Check the source indicator on a synced field before editing.',
        ],
        appLink: {
          href: '/app/boards',
          label: 'Open Boards',
        },
      },
    ],
    updatedAt: '2026-12-08',
    icon: KanbanSquare,
  },
  {
    slug: 'integrations',
    title: 'Integrations',
    description:
      'Choose which internal channels, documents and tool sources contribute to shared work memory.',
    related: ['slack', 'telegram', 'agents'],
    updatedAt: '2026-12-08',
    sections: [
      {
        title: 'Connected sources',
        body: 'Native integrations and ingest paths capture evidence that Ask can cite and suggestions can use under the same visibility rules.',
        items: [
          'Connect supported sources including Slack, GitHub, Linear, Google Drive, Monday.com, Sentry, Notion, HubSpot and Granola. Select the source and have an admin activate it.',
          'Telegram, email, notes, meetings and uploads provide additional capture paths.',
          'Notion captures selected pages and database rows. HubSpot imports selected deal pipelines and associated companies; it is a one-way workflow.',
        ],
        appLink: { href: '/app/connections', label: 'Open connections' },
        resourceLinks: [
          {
            href: '/integrations/granola',
            label: 'Granola setup, sharing and capture limits',
          },
        ],
      },
      {
        title: 'Security model',
        body: 'OAuth tokens and bearer secrets are encrypted at rest. Imported snippets are treated as external content before the agent sees them.',
        items: [
          'Admins control team-level source activation.',
          'Connection owners control what provider resources are shared.',
          'For Monday.com, selecting a parent board also captures its classic subitems; hidden “Subitems of …” helper boards are not selected separately.',
          'OAuth grants follow the signed-in member’s current team membership and visibility.',
          'Manual outbound keys represent a team and see team-visible events only.',
        ],
      },
      {
        title: 'Use Timeline from an agent',
        body: 'Connect your agent to read the same permitted work context and, with capture permission, leave progress notes.',
        appLink: {
          href: '/app/connect-agent',
          label: 'Connect your agent',
        },
        resourceLinks: [
          {
            href: '/help/agents',
            label: 'Agent setup and permissions',
          },
        ],
      },
      {
        title: 'Request deletion of captured data',
        resourceLinks: [
          {
            href: '/help/support',
            label: 'Request deletion through support',
          },
        ],
        body: 'Team owners can request permanent team deletion from Team settings → Advanced. Export data you can access first. The request immediately disables access for all members, stops new usage accrual, and requests subscription renewal cancellation. Platform admins review and perform deletion. Only platform admins can restore access before permanent deletion starts. For narrower deletion requests, use /help/support. Disconnecting alone does not erase history.',
        items: [
          'Tell us the workspace name, the connected provider, and whether you want all captured data from that source or a narrower set removed. Identify files by name or link only when needed; do not send passwords, tokens, or copies of private documents.',
          'We verify your identity and workspace authority and confirm the scope. For team-controlled data, we may need the workspace administrator’s instructions; individual rights requests are reviewed separately.',
          'We coordinate stopping affected capture before removal so background work does not recreate the data. Removing a shared personal connection can stop capture in other workspaces, so tell us if only one team is in scope.',
          'We review retained records and derived data, including search indexes, and handle removal manually. We explain any backup expiry, provider follow-up, or justified retention and confirm completed and outstanding work. We do not promise instant removal from every retained copy.',
          'Disconnecting Timeline does not delete the original files in Google Drive.',
        ],
      },
    ],
    icon: PlugZap,
  },
  {
    slug: 'agents',
    agentInstallGuide: true,
    title: 'Connect your agent to shared work memory',
    description:
      'Connect Claude Code, Codex, ChatGPT, Grok Build, Gemini CLI, VS Code / GitHub Copilot or another compatible agent to the team’s shared work memory. Retrieve decisions and history, then contribute authorized handoff notes.',
    related: ['integrations', 'work', 'objects'],
    updatedAt: '2026-12-08',
    sections: [
      {
        title: 'Why connect Timeline as well as source tools?',
        body: 'Direct connectors give an agent sources to investigate. Timeline maintains shared work memory across captured internal activity: connected projects, tasks, decisions and their source-linked history. The agent selects the relevant context for its task. Background summaries can be pending or stale; accepted state, pending changes and source claims remain distinct.',
        items: [
          'Start with a captured internal decision and ask for its reason and remaining work.',
          'A connected agent can retrieve the same workspace memory across sessions. MCP access alone does not automatically inject it into every chat.',
          'Save agent notes when requested or under an established scoped reporting agreement. Capture permission alone is not an instruction to report automatically.',
        ],
      },
      {
        title: 'Install in Codex or Claude Code',
        body: 'Give your agent https://thetimeline.cc/agents/setup.md, or use the copy-ready prompt for Codex or the repository marketplace commands for Claude Code. Both packages add the general Timeline skill and hosted Streamable HTTP MCP endpoint. The bundled connection uses browser-based OAuth instead of embedding a bearer key.',
        items: [
          'The hosted tools are timeline.search, timeline.get, timeline.subject, timeline.ask, timeline.remember, timeline.crawl, and timeline.crawl_status.',
          'The same skill adapts to status updates, exact lookups, recaps, and incident analysis without competing triggers.',
          'It distinguishes current canonical state from activity, expands material sources, and preserves citations and uncertainty.',
          'Restart Codex or Claude Code after installation, start a new task or conversation, and complete Timeline sign-in, team selection, and scope consent when prompted.',
        ],
        resourceLinks: [
          {
            href: 'https://thetimeline.cc/agents/setup.md',
            label: 'Agent setup markdown',
          },
          {
            href: 'https://github.com/timborovkov/the-timeline-ai/tree/main/plugins/timeline/skills#install-in-codex',
            label: 'Install in Codex',
          },
          {
            href: 'https://github.com/timborovkov/the-timeline-ai/tree/main/plugins/timeline/skills#install-in-claude-code',
            label: 'Install in Claude Code',
          },
        ],
      },
      {
        title: 'Connect Timeline MCP',
        body: 'Use the single /api/mcp/server URL with Streamable HTTP. Compatible clients discover Timeline OAuth from the endpoint, then open a browser for explicit sign-in, team selection, and scope consent.',
        items: [
          'The default OAuth grant is read plus capture (on by default). Read follows the signed-in member’s current team membership and visibility, including private and specifically shared evidence that member can access. Uncheck capture for a read-only grant.',
          'Approved AI-app access can be reviewed and revoked under Connected agents.',
          'Static tla_ team keys remain an Advanced fallback for manual clients and see team-visible data only. Never paste them in chat.',
          'Self-hosted users install the standalone Timeline skill and point their compatible client at their own Timeline origin.',
        ],
        appLink: {
          href: '/app/connect-agent#connected-agents',
          label: 'Manage approved AI apps',
        },
        resourceLinks: [
          {
            href: 'https://thetimeline.cc/agents/setup.md',
            label: 'Read agent setup',
          },
          {
            href: 'https://github.com/timborovkov/the-timeline-ai/tree/main/plugins/timeline/skills#connect-timeline-mcp',
            label: 'Read MCP setup',
          },
        ],
      },
      {
        title: 'Know the access boundary',
        body: 'The bundled skill uses timeline.search, timeline.get, timeline.subject, timeline.ask, timeline.remember, timeline.crawl, and timeline.crawl_status, and preserves citations. The default OAuth grant includes read plus capture (on by default) so timeline.remember can store cited evidence; unchecking capture makes the grant read-only. It cannot invoke timeline.ask. A current team owner or admin may separately approve agent:ask for paid, stateless agent turns; it may create Timeline proposals that still require human review.',
        resourceLinks: [
          {
            href: 'https://thetimeline.cc/agents/SKILL.md',
            label: 'Browse the Timeline skill',
          },
        ],
      },
      {
        title: 'Check the first result',
        body: 'Ask your connected agent to retrieve one known project decision. Open its source to confirm the workspace and access. If you enabled capture, ask it to save a short progress note and retrieve that note in a later session.',
      },
    ],
    icon: Bot,
  },
  {
    slug: 'objects',
    title: 'People, projects and other records',
    description:
      'Find the state, history, relationships and source context behind a person, project or task.',
    related: ['work', 'boards'],
    sections: [
      {
        title: 'Open a record',
        body: 'Work → Objects holds people, companies, projects, decisions and other records. Open one to see its facts, related work, discussion and supporting history.',
        items: [
          'People, companies, projects, deals, and tasks share one object system.',
          'Object pages show cited timeline activity and extracted facts.',
          'Manual edits write an activity trail instead of overwriting history silently.',
        ],
        appLink: {
          href: '/app/objects',
          label: 'Open objects',
        },
      },
      {
        title: 'Ownership and edits',
        body: 'The visibility owner controls whether an event changes from private or restricted to broader visibility. Team admins do not bypass private context.',
        items: [
          'Use object discussion comments for human judgment, @mentions, and extra context. Ping @The Timeline Bot to reply in the thread.',
          'Resolve duplicate meanings before creating a new object.',
          'Keep responsible people, priority, due dates, and next steps current for boards.',
        ],
      },
      {
        title: 'Correct a record or resolve a duplicate',
        body: 'Edit a record when its details need correcting. Review the source history when a captured statement disagrees with it. Use the cleanup and merge controls in Work → Objects for duplicates, checking the proposed result before confirming.',
      },
    ],
    updatedAt: '2026-12-08',
    icon: Boxes,
  },
  {
    slug: 'slack',
    title: 'Connect Slack',
    description: 'Capture selected conversations, ask questions and receive updates.',
    sections: [
      {
        title: 'Ask and capture in a Slack channel',
        body: 'An owner or admin opens Slack chat capture, installs the Slack app and uses Bind a conversation to choose a channel for this workspace. Invite the bot to the channel, including private channels.',
        items: [
          'Bound channels capture subsequent messages. Use /ask or @Timeline to ask a question; use /timeline note for explicit note capture.',
          'Members use Connect identity for direct messages and user-scoped actions. An unlinked sender in a bound channel can ask against team-visible workspace history, so only bind a channel whose participants should receive that context.',
        ],
        appLink: { href: '/app/team/slack', label: 'Open Slack chat capture' },
      },
      {
        title: 'Import selected channel history',
        body: 'For native history sync, connect Slack under Connections, share selected channels and have a workspace admin activate them. The app must be a member of each channel. This setup captures history; it does not by itself enable chat commands.',
        appLink: { href: '/app/connections/sources#slack', label: 'Open Slack history sources' },
      },
      {
        title: 'Confirm capture',
        body: 'Send a new message in the selected channel, then find it on Timeline. Ask about that message in the web app and open its citation.',
      },
      {
        title: 'If messages are missing',
        body: 'Check source activation, bot membership and the connection’s health. Reconnect if Slack permissions changed.',
        items: [
          'Native capture uses events plus scheduled recovery. The configured recovery window is 48 hours; older missed changes may need manual resync.',
          'Large channels and Slack API limits can delay history reads. Some missed reply edits or reactions need manual resync even inside the recovery window.',
        ],
      },
      {
        title: 'Give an external agent access to captured Slack work',
        body: 'Connect your agent to Timeline through MCP and authorize the intended workspace. It can retrieve Slack activity already captured there, subject to its permissions. This does not give the agent direct Slack access or install it as a Slack bot.',
        resourceLinks: [{ href: '/help/agents', label: 'Connect an agent to Timeline' }],
      },
      {
        title: 'Ask and receive updates',
        body: 'Use /ask or mention @Timeline in a configured channel. Direct chats require your linked identity. For personal schedules or shared channel delivery, follow updates help.',
      },
    ],
    related: ['updates', 'agents', 'integrations'],
    updatedAt: '2026-11-29',
    icon: PlugZap,
  },
  {
    slug: 'telegram',
    title: 'Connect a Telegram group',
    description: 'Capture messages and voice notes, then ask about the work.',
    sections: [
      {
        title: 'Link the group',
        body: 'A workspace admin creates a group token in Connections. Add the bot, then a Telegram group admin runs /link with that token inside the group.',
        items: [
          'Group tokens are single-use and expire after 15 minutes. Create a new one if linking fails.',
          'Groups and supergroups are supported; channels are not.',
        ],
        appLink: {
          href: '/app/connections',
          label: 'Open Connections',
        },
      },
      {
        title: 'Check your first capture',
        body: 'Send a new message or voice note after linking and find it on Timeline. The connection does not import older group history.',
      },
      {
        title: 'Understand group questions',
        body: 'Anyone in a bound group can use /ask. An unlinked sender can ask against team-visible history through the team agent. This is not limited to that group’s messages. Choose a workspace and group whose members should receive that context.',
      },
      {
        title: 'Link your own account',
        body: 'Use a personal token in a direct chat with the bot to connect your identity. Plain-text direct messages ask the agent; use explicit capture to add a note. Use the web app to inspect rich source citations.',
      },
      {
        title: 'If capture or delivery stops',
        body: 'Check that the group is still linked and the bot remains present with the required permissions. For daily delivery, confirm the selected workspace destination. Unlinking stops future capture; it does not delete the existing record.',
      },
    ],
    related: ['updates', 'agents', 'integrations'],
    updatedAt: '2026-11-29',
    icon: Inbox,
  },
  {
    slug: 'updates',
    title: 'Schedule and receive updates',
    description: 'Choose a personal briefing or configure the shared daily update.',
    sections: [
      {
        title: 'Create a personal update',
        body: 'Open Work → Updates. Choose a preset, schedule and an available destination. Confirm the displayed workspace timezone, then save the schedule.',
        items: [
          'Personal updates can cover workspace activity or matches from saved views you follow.',
          'Personal delivery follows your visibility. Connect Slack or Telegram before choosing its direct-message destination.',
        ],
        appLink: {
          href: '/app/updates',
          label: 'Open Updates',
        },
      },
      {
        title: 'Send the workspace daily update to a shared chat',
        body: 'An owner or admin configures shared delivery under Team → General → Digest destinations. Choose a bound Slack channel or Telegram chat.',
        items: [
          'This is a workspace update, not a summary restricted to the destination channel or group.',
          'Check that everyone in the destination should receive the workspace update.',
        ],
        appLink: {
          href: '/app/team?section=general',
          label: 'Open workspace settings',
        },
      },
      {
        title: 'Find earlier updates',
        body: 'From Work → Updates, open Update history. Home also shows the Workspace brief for recent activity.',
      },
      {
        title: 'Troubleshoot a missing delivery',
        body: 'Check that the schedule and destination are enabled, the timezone is correct and the connection is healthy. For DMs, link your identity; Telegram also needs an existing conversation with the bot. Check Usage if new processing has paused.',
      },
    ],
    related: ['work', 'slack', 'telegram'],
    updatedAt: '2026-11-29',
    icon: ClipboardList,
  },
  {
    slug: 'capture-limits',
    title: 'History and recovery limits',
    description: 'Check what each native connector can recover when activity is delayed or missed.',
    icon: PlugZap,
    updatedAt: '2026-11-29',
    related: ['integrations', 'slack', 'capture'],
    sections: [
      ...CONNECTORS.map((connector) => ({
        id: connector.slug,
        title: connector.name,
        body: connector.captureLimits.join(' '),
        items: [...connector.limitations],
        resourceLinks: [
          {
            href: `/integrations/${connector.slug}`,
            label: `${connector.name} setup and permissions`,
          },
        ],
      })),
      {
        id: 'granola',
        title: 'Granola',
        body: 'Capture selected folders and their descendants. Choose Last 30 days or New notes only when an admin activates a source; coverage uses the note’s creation date. Already active folders retain their original cutoff.',
        items: [
          'Only notes with generated summaries are exposed by Granola. Restricted or missing transcripts produce summary-only capture. Summaries are generated or edited material, not verbatim transcripts.',
          'Selected summaries and available transcripts become team-visible evidence. Separate private-note fields, recordings and attachments are excluded, but summaries may contain private-note information. Review them before sharing.',
          'Webhooks prompt capture of updates; periodic checks recover missed notifications. Timeline does not edit or delete notes in Granola.',
          'Removing folders, disconnecting, deleting upstream notes or changing upstream access does not erase captured history. Replacing a key pauses capture until an admin reviews and reactivates the sources. Contact support to request deletion of captured evidence.',
        ],
        resourceLinks: [{ href: '/integrations/granola', label: 'Granola setup and permissions' }],
      },
    ],
  },
];

/** Reading order for the help overview and sidebar. Every guide belongs to exactly one group. */
export const HELP_GROUPS: readonly {
  id: string;
  title: string;
  intro: string;
  slugs: readonly HelpSlug[];
}[] = [
  {
    id: 'start',
    title: 'Start here',
    intro: 'Three guides take you from an empty workspace to an answer you can check.',
    slugs: ['capture', 'integrations', 'agents'],
  },
  {
    id: 'sources',
    title: 'Connect sources',
    intro: 'Set up a chat, add documents and see what each connection can recover.',
    slugs: ['slack', 'telegram', 'documents', 'capture-limits'],
  },
  {
    id: 'work',
    title: 'Use the record',
    intro: 'Follow tasks and decisions, browse records and receive updates.',
    slugs: ['work', 'objects', 'boards', 'updates'],
  },
  {
    id: 'account',
    title: 'Plans and billing',
    intro: 'Plans, Included usage and payment settings.',
    slugs: ['billing'],
  },
];

export function findHelpPage(slug: string): HelpPage | undefined {
  return HELP_PAGES.find((page) => page.slug === slug);
}
