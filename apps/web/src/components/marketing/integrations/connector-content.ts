import type { NativeProviderId } from '@timeline/db/integration-providers';
import { NATIVE_PROVIDER_LABELS } from '@timeline/shared/integrations/provider-labels';
import { listCatalog } from '@timeline/shared/integrations/registry';
import type { CatalogEntry } from '@timeline/shared/integrations/registry';

import { PUBLIC_DEMO_STORY } from '@/components/marketing/public-demo-story';
import type { MarketingScreenshotSlot } from '@/components/marketing/screenshot-slot';
import { GOOGLE_DRIVE_LIMITED_USE_POLICY } from '@/lib/google-drive-limited-use';
import type { NativeIngestionProvider as ConnectorSlug } from '@/lib/public-site/types';

interface ConnectorRecord {
  label: string;
  detail: string;
  time: string;
}

interface ConnectorRecipe {
  title: string;
  summary: string;
  sources: readonly string[];
}

interface ConnectorFaq {
  question: string;
  answer: string;
}

export interface ConnectorContent {
  slug: ConnectorSlug;
  providerId: NativeProviderId;
  name: string;
  eyebrow: string;
  hero: string;
  intro: string;
  seoTitle: string;
  seoDescription: string;
  logo: string;
  lightLogoTileInDarkMode: boolean;
  capability: 'Native integration';
  lastReviewed: `${number}-${number}-${number}`;
  captureStatement: string;
  providerStatement: string;
  diagram: {
    question: string;
    records: readonly ConnectorRecord[];
    answer: string;
    citations: readonly string[];
  };
  exampleQuestions: readonly string[];
  scenario: {
    title: string;
    situation: string;
    chronology: readonly string[];
    result: string;
  };
  capturedRecords: readonly string[];
  recipes: readonly ConnectorRecipe[];
  setup: readonly string[];
  permissions: readonly string[];
  captureLimits: readonly string[];
  limitations: readonly string[];
  faqs: readonly ConnectorFaq[];
  related: readonly ConnectorSlug[];
  screenshot?: MarketingScreenshotSlot;
}

export interface ConnectorRouteSummary {
  path: `/integrations/${ConnectorSlug}`;
  slug: ConnectorSlug;
  providerId: NativeProviderId;
  name: string;
  capability: 'native';
  indexable: true;
  lastReviewed: string;
  description: string;
}

// Shared default for connectors last checked together. Drive lastReviewed is
// set per-connector when that page is re-audited against product truth.
const LAST_REVIEWED = '2026-11-29' as const;
const DEMO_CONNECTORS = PUBLIC_DEMO_STORY.connectors;

export const CONNECTORS: readonly ConnectorContent[] = [
  {
    slug: 'slack',
    providerId: 'slack',
    name: NATIVE_PROVIDER_LABELS.slack,
    eyebrow: 'Conversation becomes chronology',
    hero: 'Keep the decisions beyond the thread.',
    intro: 'Bring selected Slack conversations into the work record alongside your other sources.',
    seoTitle: 'Slack integration for a connected work record',
    seoDescription:
      'Sync selected Slack messages, threads and file-share metadata into a shared work record. Keep decisions and commitments connected to their sources.',
    logo: '/connectors/slack.svg',
    lightLogoTileInDarkMode: true,
    capability: 'Native integration',
    lastReviewed: LAST_REVIEWED,
    captureStatement:
      'Timeline captures history from selected channels as immutable, citable events. Its separate Slack conversation mode handles direct agent chats, explicit capture, /ask, and @Timeline replies.',
    providerStatement:
      'Slack remains the place where messages are sent, channels are managed, and workspace permissions are administered. Timeline does not replace or modify those Slack workflows.',
    diagram: DEMO_CONNECTORS.slack.diagram,
    exampleQuestions: [
      'What did the team decide about pricing last week?',
      'Which customer promises are still open in #accounts?',
      'Summarize the launch discussion and link every source.',
      'What changed after the incident thread started?',
    ],
    scenario: DEMO_CONNECTORS.slack.scenario,
    capturedRecords: [
      'Messages in selected public channels where the Slack app is a member',
      'Messages in selected private channels where the bot is present',
      'Thread roots and replies',
      'File shares and file metadata',
      'First-observed reaction aggregates anchored to message time, with their initial count and user snapshot',
      'Message edits observed during reconciliation',
    ],
    recipes: [
      {
        title: 'Decision to delivery',
        summary: 'Connect the discussion to the issue and pull request that implemented it.',
        sources: ['Slack', 'Linear', 'GitHub'],
      },
      {
        title: 'Client handoff',
        summary: 'Combine client-channel decisions with the latest supporting documents.',
        sources: ['Slack', 'Google Drive'],
      },
      {
        title: 'Incident narrative',
        summary: 'Place the response thread beside the error lifecycle and the code fix.',
        sources: ['Slack', 'Sentry', 'GitHub'],
      },
    ],
    setup: [
      'Connect your Slack workspace in Connections.',
      'Choose the channels to share, then invite the app to every selected public or private channel before syncing.',
      'Have a team admin activate the shared channel sources.',
      'Wait for selected history to sync. To ask from Slack, configure the conversation connection using Slack help.',
    ],
    permissions: [
      'Timeline requests channel and group read/history access, plus file, reaction, and user read access.',
      'A selected public or private channel is readable only when the Slack app is a member; the native connector does not intersect bot access with the authorizing person’s own channel membership.',
      'The OAuth installation is initiated by a person, but native history sync uses the workspace bot token. Only channels the connection owner has shared with the team can be activated, and every selected channel still requires bot membership for history reads.',
      'Previously captured evidence remains team-scoped if a connection later needs attention.',
    ],
    captureLimits: [
      'Only selected channels where the app is a member are captured. File shares include metadata, not attachment contents.',
      'History sync runs daily. After the initial import, it looks back 48 hours; older edits, reactions and replies to older threads can be missed.',
      'Large channels and threads take multiple jobs. Captured reaction counts are snapshots, not live totals.',
    ],
    limitations: [
      'Slack file shares contribute the title, filename, MIME type, and private source URL. This native history path does not download or inspect attachment bodies.',
      'Native workspace ingestion reconciles selected channels daily; it is not a real-time mirror of every workspace event.',
      'After the initial history backfill, reconciliation looks back 48 hours. Edits and reactions on older messages, along with new replies whose thread root is older than that window, may not be observed.',
      'Slack history is processed in bounded batches. Unfinished pages retain a continuation for a later job; large channels can take multiple jobs to become current. The 48-hour recent lookback still limits recovery of older edits.',
      'Slack thread replies retain a page continuation when a batch cannot finish. Large threads can take multiple jobs to become current.',
      'A reaction row is immutable, keyed by message plus emoji, and uses the source message timestamp rather than the time someone reacted. Later users or count changes for an already captured emoji do not update that row, so its count and user list remain the first-observed snapshot.',
      'The source picker returns at most 2,000 non-archived channels, but does not preserve Slack’s membership flag. A listed public channel still requires the bot to be invited, private channels without the app are absent, and channels beyond the listing cap cannot be selected.',
      'Timeline does not send, edit, delete, archive, or administer Slack messages through this native history sync.',
    ],
    faqs: [
      {
        question: 'Does Timeline index our entire Slack workspace?',
        answer:
          'No. A connection owner shares specific channels, a team admin activates only the sources the team wants in Timeline, and the Slack app must be a member of each selected public or private channel before history sync can read it.',
      },
      {
        question: 'Can Timeline read private Slack channels?',
        answer:
          'It can read selected private channels where the Slack app is present. Access follows the bot token and is not intersected with the authorizing person’s current membership, so the bot can retain access after that person leaves a channel.',
      },
      {
        question: 'Is Slack search being replaced?',
        answer:
          'No. Slack still searches Slack. Timeline connects selected Slack evidence to chronology and work from other systems, then produces cited cross-tool answers.',
      },
      {
        question: 'Is /ask part of this sync?',
        answer:
          'The same Slack app can support both, but they are distinct modes. Native ingestion passively syncs selected channel history; conversation mode handles /ask, @Timeline, and explicit capture.',
      },
    ],
    related: ['google-drive', 'linear', 'github'],
    screenshot: {
      file: '12-timeline-slack-dark.png',
      alt: 'Timeline filtered to Slack captures from selected channels.',
      caption:
        'Selected Slack channels land on the chronology as immutable events, each with who said it, where and when.',
    },
  },
  {
    slug: 'github',
    providerId: 'github',
    name: NATIVE_PROVIDER_LABELS.github,
    eyebrow: 'Code activity becomes release history',
    hero: 'Connect what shipped to why it mattered.',
    intro:
      'Follow work from issue through review and release, alongside the conversations behind it.',
    seoTitle: 'GitHub integration for cited release history',
    seoDescription:
      'Sync GitHub pull requests, issues, reviews, comments, commits, releases, and workflow runs into a cited chronology with The Timeline.',
    logo: '/connectors/github.svg',
    lightLogoTileInDarkMode: true,
    capability: 'Native integration',
    lastReviewed: LAST_REVIEWED,
    captureStatement:
      'Timeline captures selected repository activity as immutable evidence and can map synced issues and pull requests to human-readable work items.',
    providerStatement:
      'GitHub continues to host repositories, reviews, checks, releases, access rules, and branch protection. Timeline reads authorized activity; it does not become your code host.',
    diagram: DEMO_CONNECTORS.github.diagram,
    exampleQuestions: [
      'What did GitHub publish in last week’s releases?',
      'Which pull requests changed the migration path?',
      'What was discussed before PR #482 was approved?',
      'Which CI failures delayed the release?',
    ],
    scenario: DEMO_CONNECTORS.github.scenario,
    capturedRecords: [
      'Pull requests and first-observed snapshots within each lifecycle state',
      'Issues and first-observed snapshots within each lifecycle state',
      'Issue comments and pull request conversation comments',
      'Review summaries and inline review comments',
      'Default-branch commits within the initial-history cap, plus observed push activity',
      'Releases and GitHub Actions workflow runs',
    ],
    recipes: [
      {
        title: 'Plan versus published',
        summary: 'Reconcile Linear issue movement with code, CI, and GitHub release publication.',
        sources: ['Linear', 'GitHub'],
      },
      {
        title: 'Incident to fix',
        summary:
          'Trace a Sentry issue through the pull request and GitHub release tied to remediation.',
        sources: ['Sentry', 'GitHub'],
      },
      {
        title: 'Release communication',
        summary: 'Pair GitHub release publication with the decisions that preceded it in Slack.',
        sources: ['Slack', 'GitHub'],
      },
    ],
    setup: [
      'Connect GitHub in Connections and authorize the repositories you want included.',
      'Choose individual repositories for a fixed scope. Use an organization scope only when the GitHub App installation covers every repository you expect Timeline to sync.',
      'Have a team admin activate the shared sources.',
      'Check that activity from a selected repository appears on Timeline.',
    ],
    permissions: [
      'Timeline requests repo and read:org OAuth scopes.',
      'The GitHub App needs read access to Contents, Issues, Pull requests, Actions, and Metadata for the complete record.',
      'Organization discovery uses the connection owner’s access. Repository capture requires a matching GitHub App installation and uses its repository permissions; missing installation access stops capture.',
      'OAuth tokens and GitHub App credentials are encrypted at rest.',
    ],
    captureLimits: [
      'Capture follows the GitHub App’s repository access and the sources your team activates.',
      'Webhooks capture new activity; daily recovery is bounded. Busy repositories can exceed scan limits, and recovery does not reconstruct every missed review or status transition.',
      'A merged pull request or published release does not prove deployment or customer acceptance.',
    ],
    limitations: [
      'Board imports are opt-in. A completed GitHub issue can complete its linked task, a closure marked not planned cancels it, and reopening returns it to To do. Enable merged PR tracking to record standalone merges as completed project tasks.',
      'A published GitHub release is publication evidence, not proof of a production deployment. This connector does not ingest GitHub deployment or environment records.',
      'Initial default-branch commit history is capped at 2,000 commits. If a repository has more, older commits are omitted and the current backfill does not resume past that cap.',
      'Other bounded GitHub scans also stop without continuing past 2,000 pull requests per state, 2,000 combined issue-endpoint entries, 2,000 releases or workflow runs per surface, and 2,000 review summaries per pull request. GitHub’s issues endpoint mixes issues and pull requests; Timeline filters PR entries only after fetching, so PRs consume the shared 2,000-entry scan budget and can leave fewer genuine issues. Issue and inline-review comment surfaces use a separate continuation path.',
      'The source picker lists at most 2,000 organizations and the 2,000 most recently updated repositories available to the OAuth user. Older repositories outside that window cannot be chosen as individual fixed-scope sources.',
      'An organization source also expands at most its 2,000 most recently updated repositories. Older repositories beyond that cap are omitted even when the GitHub App installation has all-repository access.',
      'For an organization scope, install the GitHub App for all repositories you expect Timeline to capture. A repository visible to the OAuth user but excluded from a selected-repositories App installation can be selected yet fail to sync.',
      'GitHub App installation discovery is paginated. If a repository owner cannot be matched to an installation, capture stops and asks you to review App access and reconnect. No broader OAuth credential is substituted for repository capture.',
      'Scheduled GitHub reconciliation runs daily. Without a matching webhook or another targeted sync trigger, recoverable activity can remain stale for a day.',
      'Commit reconciliation polls the repository default branch. A missed push webhook for commits that exist only on an unmerged non-default branch is not recovered unless those commits later reach the default branch.',
      'Polling retains issue and pull-request lifecycle state for at most 5,000 IDs per map. After an older closed entry is pruned, a missed reopen webhook can be lost because polling may reuse the original immutable open key.',
      'Issue and pull-request records are first-observed snapshots within each lifecycle state. Title, body, assignee, label, or milestone edits that do not change lifecycle state reuse the existing immutable row and do not create new chronology evidence.',
      'Release revisions are keyed by release lifecycle plus a digest of tag, name, and body, not by update time. If release content returns to a previously captured combination, Timeline reuses the earlier immutable row instead of recording the repeated value as new chronology evidence.',
      'Missing pull-request permission can leave PR activity incomplete while other readable repository surfaces continue to sync.',
      'An organization scope is access-aware; private or SAML-protected repositories may require additional GitHub authorization.',
      'Timeline does not push code, merge pull requests, change repository settings, or replace GitHub release controls.',
    ],
    faqs: [
      {
        question: 'Can I connect only one repository?',
        answer:
          'Yes, when it appears in the picker’s 2,000 most recently updated repositories. Older repositories beyond that cap cannot currently be selected individually. Organization selection also expands at most 2,000 recently updated repositories and should be used only when the GitHub App installation covers every repository you expect Timeline to sync.',
      },
      {
        question: 'Does Timeline capture review comments?',
        answer:
          'Yes. It captures review summaries, ordinary pull request conversation comments, and inline review comments when the GitHub App has the required access.',
      },
      {
        question: 'Does Timeline modify GitHub?',
        answer:
          'No. The native integration is a read and capture path for cited evidence. GitHub remains authoritative for code, reviews, checks, and releases.',
      },
      {
        question: 'How quickly does activity appear?',
        answer:
          'Configured signed webhooks carry normal PR, issue, release, workflow, and push activity promptly. Scheduled reconciliation runs daily across repository surfaces, but commit recovery polls only the default branch, so non-default-branch-only pushes rely on webhook delivery.',
      },
    ],
    related: ['linear', 'sentry', 'slack'],
  },
  {
    slug: 'linear',
    providerId: 'linear',
    name: NATIVE_PROVIDER_LABELS.linear,
    eyebrow: 'Issue movement becomes a work narrative',
    hero: 'Keep the reason behind the status.',
    intro:
      'Import a Linear team’s issues into a Timeline board and keep task statuses in sync beside the conversations and code that explain them.',
    seoTitle: 'Linear integration for cited project history',
    seoDescription:
      'Sync Linear issues, comments, status, assignee, priority, and project changes into The Timeline for cited project updates and answers.',
    logo: '/connectors/linear.svg',
    lightLogoTileInDarkMode: false,
    capability: 'Native integration',
    lastReviewed: LAST_REVIEWED,
    captureStatement:
      'Timeline captures activity from selected Linear teams and treats synced issues and projects as evidence-backed work artifacts.',
    providerStatement:
      'Linear remains the system for creating, prioritizing, assigning, and moving issues and projects. Timeline does not replace Linear planning or mutate its records through this integration.',
    diagram: DEMO_CONNECTORS.linear.diagram,
    exampleQuestions: [
      'Which ENG issues did the team complete this week?',
      'Why did the launch project move dates?',
      'What high-priority work is still blocked?',
      'Which issue comments changed the implementation plan?',
    ],
    scenario: DEMO_CONNECTORS.linear.scenario,
    capturedRecords: [
      'Issues, titles, descriptions, identifiers, and lifecycle changes',
      'Issue comments and distinct observed comment bodies',
      'Distinct observed status buckets',
      'Distinct observed assignee values',
      'Distinct observed priority values',
      'Projects and distinct observed project field states',
    ],
    recipes: [
      {
        title: 'Issue to release',
        summary: 'Show whether planned work reached review, CI, and release.',
        sources: ['Linear', 'GitHub'],
      },
      {
        title: 'Decision to issue',
        summary: 'Connect the channel conversation to the resulting project change.',
        sources: ['Slack', 'Linear'],
      },
      {
        title: 'Launch readiness',
        summary: 'Compare project state with the latest launch checklist and runbook.',
        sources: ['Linear', 'Google Drive'],
      },
    ],
    setup: [
      'Connect your Linear account in Connections.',
      'Choose the Linear teams you are allowed to share.',
      'Have a Timeline team admin activate the selected sources.',
      'Check that a selected issue and its activity appear on Timeline.',
    ],
    permissions: [
      'Timeline requests Linear’s read scope.',
      'The connection owner can share only Linear teams they are allowed to access.',
      'Non-owners cannot browse unshared provider resources through Timeline.',
      'Connection tokens are encrypted at rest and team activation is separate from personal authorization.',
    ],
    captureLimits: [
      'Capture is limited to selected teams and the connected account’s access.',
      'Webhooks record changes as they arrive. Daily recovery captures current snapshots and can miss intermediate workflow states.',
      'Large histories and comments have scan limits. Timeline cannot guarantee a complete audit of every past change.',
    ],
    limitations: [
      'The first sync captures current issue and project fields, not their earlier field transitions. Status, assignee, priority, and project-change history begins when Timeline starts observing the selected team.',
      'Linear processes issues, comments and projects in bounded batches across the selected teams. Page checkpoints preserve unfinished scans for continuation; high-volume sources may require multiple jobs before all supported records are current.',
      'Scheduled Linear reconciliation runs daily. Without webhook delivery, supported issue, comment, and project changes can remain stale for a day.',
      'The Linear source picker lists at most the first 2,000 teams returned by the API; teams beyond that cap cannot be selected.',
      'Without webhook delivery, reconciliation can miss a move between Linear workflow states that normalize to the same Timeline bucket, such as Backlog to Todo or In Progress to In Review, when no other captured field changes.',
      'Polling retains issue status for at most 5,000 issue IDs. After pruning, a missed reopen webhook can be lost when polling regenerates the original open-state digest.',
      'Linear issue, comment, and project events are keyed by their current captured field digest. If fields return to a previously captured combination, the reversion reuses that immutable row and does not create new chronology evidence.',
      'Only activated teams are captured; unselected Linear work stays outside Timeline.',
      'Timeline records the work history but does not create, edit, assign, or reprioritize Linear issues through this native sync.',
      'Fields outside the supported issue, comment, and project surfaces may not appear as distinct timeline events.',
    ],
    faqs: [
      {
        question: 'Can Timeline sync only one Linear team?',
        answer:
          'Yes. The connection owner shares selected teams, and the Timeline admin activates only the desired sources.',
      },
      {
        question: 'Are issue comments searchable?',
        answer:
          'Yes. Captured issue comments become citable history and can support answers alongside issue and project changes.',
      },
      {
        question: 'Will Timeline change our Linear issues?',
        answer:
          'No. This native integration reads selected work into Timeline. Linear remains authoritative for issue and project state.',
      },
      {
        question: 'Why combine Linear with GitHub?',
        answer:
          'Linear explains the plan and issue movement; GitHub provides implementation, review, CI, and release evidence. Timeline can answer across both without flattening their roles.',
      },
    ],
    related: ['github', 'slack', 'google-drive'],
  },
  {
    slug: 'google-drive',
    providerId: 'google_drive',
    name: NATIVE_PROVIDER_LABELS.google_drive,
    eyebrow: 'File change becomes durable evidence',
    hero: 'Keep the context behind the document.',
    intro:
      'Bring relevant changes from selected Google Drive files into the work record, alongside the conversations and decisions they inform.',
    seoTitle: 'Google Drive integration for cited document answers',
    seoDescription:
      'Capture selected Google Drive Docs, Sheets, Slides, PDF, and Word changes in The Timeline as cited evidence, using Drive push notifications and a quiet-window debounce.',
    logo: '/connectors/google-drive.svg',
    lightLogoTileInDarkMode: false,
    capability: 'Native integration',
    lastReviewed: LAST_REVIEWED,
    captureStatement:
      'Timeline records selected Drive changes as cited events after a quiet editing window. It keeps the latest extracted text to detect later edits, then deletes that text when the team disconnects the Drive source or the file leaves the selection. It does not copy Drive files into the document drive.',
    providerStatement:
      'Google Drive remains the place where files are authored, shared, organized, and permissioned. Stay in Drive alone for day-to-day editing, comments, and sharing. Timeline reads selected project-relevant changes into the cited work record beside Slack and Linear; it is not a second Docs editor and does not rewrite source files.',
    diagram: DEMO_CONNECTORS.googleDrive.diagram,
    exampleQuestions: [
      'Summarize the latest partnership agreement.',
      'What changed between the last two launch plans?',
      'Which document supports the pricing decision?',
      'Which files changed in the client shared drive this week?',
    ],
    scenario: DEMO_CONNECTORS.googleDrive.scenario,
    capturedRecords: [
      'project-relevant edits to activated Docs, Sheets, Slides, PDF, and Word files after the Drive changes cursor is set. Native Docs include every tab, including nested child tabs; native Sheets include every tab, including hidden tabs',
      'New or resolved comments, replies, and sharing with domains outside the Timeline team as strong signals',
      'Optional links from a watched folder or file to an existing Timeline object',
      'File names, MIME types, modification times, owners, and source links',
      'Changed sections sent to a small billed model that first judges changes to project facts such as owners, deadlines, scope and decisions',
      'Latest extracted text used to detect later edits; formatting-only and tiny edits are skipped before any LLM call',
    ],
    recipes: [
      {
        title: 'Conversation plus contract',
        summary: 'Answer from the client discussion and the governing document together.',
        sources: ['Slack', 'Google Drive'],
      },
      {
        title: 'Plan plus checklist',
        summary: 'Compare project movement with the latest runbook or launch plan.',
        sources: ['Linear', 'Google Drive'],
      },
      {
        title: 'Board plus brief',
        summary: 'Connect operational records to the documents that define their scope.',
        sources: ['Monday.com', 'Google Drive'],
      },
    ],
    setup: [
      'Connect your Google Drive account in Connections.',
      'Pick My Drive, folders, shared drives, and/or specific Docs, Sheets, Slides, PDF, or Word files to share with the team.',
      'Have a Timeline team admin activate those sources, and optionally link a watched folder or file to a Timeline object.',
      'After the initial baseline, make a relevant change in a watched file and allow processing to finish before looking for it on Timeline.',
    ],
    permissions: [
      'OAuth requests `openid`, `email`, and `https://www.googleapis.com/auth/drive.readonly`. Google’s stable subject identifier anchors the provider account identity, and its primary email labels the connection. Sign-in with Google is a separate `openid email profile` request and never includes Drive scopes.',
      'The connection sees only files the authorizing Google account is allowed to read. Timeline uses that access to capture selected Docs, Sheets, Slides, PDF, and Word changes, including comments and sharing signals used for change detection.',
      'Selecting a folder, file, or shared drive admits only that subtree. My Drive root walks ancestry to `root` and does not admit Shared with me.',
      'Non-owners cannot use Timeline to browse the connection owner’s unshared Drive resources. A team admin activates the sources you share. Captured events follow Timeline visibility rules. Timeline does not edit Drive files or change Drive sharing.',
      'OAuth credentials are encrypted at rest. Timeline keeps hashes and the latest extracted text to detect later edits, not a Drive document archive.',
      `${GOOGLE_DRIVE_LIMITED_USE_POLICY} Drive content is used only to provide and improve the user-facing capture features described here. A small billed model may read changed passages to judge changes to project facts such as owners, deadlines, scope and decisions. PDF, Word, and Slides text is extracted then deleted. Timeline does not use Google user data to train general-purpose models.`,
      'Removing your personal Google connection deletes its credentials and disables dependent sources, but retains snapshots and captured history. Disconnecting a team’s Drive source cleans up its snapshots and temporary extracts. Request deletion of captured history through Help → Support; requests are handled manually after identity and workspace authority checks. You can also remove Timeline in Google Account permissions.',
    ],
    captureLimits: [
      'Connecting starts a changes cursor; it does not import your archive. The first observation of a selected file establishes a baseline without creating a Timeline event.',
      'Later relevant changes are captured after an editing pause, usually about 15 minutes and at most an hour. Missed notifications may wait for daily recovery.',
      'Timeline keeps the latest extracted text for change detection, not every file version. That text is deleted when the team disconnects the Drive source or the file leaves the selection; captured events remain.',
      'Only supported, selected files are processed. A changed file can be skipped when no project link or relevance match is found.',
    ],
    limitations: [
      'Activation sets a Drive changes cursor and registers `changes.watch`. Historical files are not enumerated. Changes before that cursor are never returned. The first time Timeline sees a selected file after that cursor, it stores a baseline snapshot without writing an event.',
      'Drive push notifications do not include file ids. The webhook-delivery worker records the channel ping, then a targeted `drive.changes` job lists changes and enqueues one delayed `drive.file` job per in-scope file, coalesced by BullMQ job id. Trailing debounce extends that delayed job up to one hour from the first notification.',
      'A scheduled `changes.list` pass recovers missed push notifications about once a day. Without a matching push notification or another targeted sync, a recoverable edit can remain stale for nearly a day. The changes feed is processed in bounded pages; unfinished scans continue on a later job.',
      'Formatting-only and tiny edits are skipped before any LLM call. Remaining hunks go to a small billed model that first judges changes to project facts such as owners, deadlines, scope and decisions. At most 8 judged files per document per day and 200 judged files per connection per day. Paid PDF, Word, and Slides extraction is separately capped at 4 per file per day and 40 per connection per day. Exhausted budgets reschedule instead of dropping the pending edit.',
      'Timeline hashes the full extracted text and keeps the latest extracted text to detect later changes, plus a truncated prefix and suffix. Older retained states keep hashes only. That latest extracted text is deleted when the team disconnects the Drive source, when the file is removed, or when remaining selections no longer cover it. Timeline does not harvest Drive files into the document drive. PDF, Word, and Slides text is extracted transiently by the document-extract service.',
      'Files over 20 MB and unsupported Google-native formats are skipped. Pending suggested inserts in Google Docs are not treated as committed text until they are accepted. Comments and replies are snapshotted for change detection and packed into events when they change; Timeline is not a Drive comments archive. Timeline does not edit files, change sharing, or replace Google Docs collaboration.',
      'The folder picker lists at most 1,000 children per folder. Name search returns at most 50 matching files. The top-level shared-drive list is capped at 100.',
    ],
    faqs: [
      {
        question: 'Which Google Drive sources can I activate?',
        answer:
          'The source picker can browse My Drive, folders, shared drives, and specific Docs, Sheets, Slides, PDF, and Word files. Only activated selections are read. Shared with me stays out unless you pick those files explicitly.',
      },
      {
        question: 'Does Timeline store a copy of each document?',
        answer:
          'Timeline hashes and diffs the full extracted text and keeps the latest extracted text so later edits can be detected. That text is deleted on disconnect, when the file is removed, or when remaining selections no longer cover it. Older retained states keep hashes only. Timeline does not harvest Drive files into the document drive.',
      },
      {
        question: 'How quickly do edits appear?',
        answer:
          'Drive notifies Timeline through `changes.watch`. Capture waits until the document has been quiet for about 15 minutes, and never longer than one hour from the first notification in that burst, so an editing session is processed once. A scheduled `changes.list` pass recovers missed notifications about once a day.',
      },
      {
        question: 'Does Timeline write changes back to Drive?',
        answer:
          'No. Stay in Drive for editing, comments, and permissions. Drive remains authoritative. The integration is a read and capture path, not a second Docs editor.',
      },
    ],
    related: ['slack', 'linear', 'monday'],
  },
  {
    slug: 'monday',
    providerId: 'monday',
    name: NATIVE_PROVIDER_LABELS.monday,
    eyebrow: 'Board activity becomes an evidence trail',
    hero: 'See the work beyond the board.',
    intro:
      'See how selected boards and WorkDocs changed, with the conversations behind each update.',
    seoTitle: 'Monday.com integration for cited board history',
    seoDescription:
      'Sync Monday.com boards, records, subitems, updates, columns, replies, and WorkDocs into The Timeline as cited operational evidence.',
    logo: '/connectors/monday.svg',
    lightLogoTileInDarkMode: false,
    capability: 'Native integration',
    lastReviewed: LAST_REVIEWED,
    captureStatement:
      'Timeline captures selected boards, nested records, conversations, schema, and WorkDocs as immutable, citable history.',
    providerStatement:
      'Monday.com remains the place where boards, automations, columns, assignments, and WorkDocs are managed. Timeline does not replace or control the board.',
    diagram: DEMO_CONNECTORS.monday.diagram,
    exampleQuestions: [
      'Which launch-board records changed this week?',
      'Why did this implementation move to at risk?',
      'Which subitems are blocking the parent record?',
      'What did the latest WorkDoc change about the plan?',
    ],
    scenario: DEMO_CONNECTORS.monday.scenario,
    capturedRecords: [
      'Selected boards and board schema',
      'Items, subitems, and multi-level descendants supported by the board',
      'Owners, statuses, due fields, and other column activity',
      'Item updates and threaded replies',
      'Record lifecycle and deletion observations',
      'Selected WorkDocs and document updates within the block-ingestion cap',
    ],
    recipes: [
      {
        title: 'Board plus client conversation',
        summary: 'Explain record movement with the discussion that caused it.',
        sources: ['Monday.com', 'Slack'],
      },
      {
        title: 'Board plus source document',
        summary: 'Ground delivery status in the brief, agreement, or runbook.',
        sources: ['Monday.com', 'Google Drive'],
      },
      {
        title: 'Operational incident',
        summary: 'Connect affected customer records to the engineering incident trail.',
        sources: ['Monday.com', 'Sentry', 'GitHub'],
      },
    ],
    setup: [
      'Connect your Monday.com account in Connections.',
      'Choose the boards and WorkDocs to share. Selecting a board includes its subitems.',
      'Have a Timeline team admin activate the shared sources.',
      'Check that a selected board’s activity appears on Timeline.',
    ],
    permissions: [
      'Timeline requests read scopes for boards, users, updates, WorkDocs, and account metadata.',
      'Webhook read and write scopes allow Timeline to provision selected-board webhooks.',
      'The connection owner exposes only boards and WorkDocs they deliberately share with the Timeline team.',
      'OAuth tokens are encrypted at rest and captured events remain team-scoped.',
    ],
    captureLimits: [
      'Capture covers selected boards, their subitems and selected WorkDocs. Provider access and content limits still apply.',
      'Board webhooks provide prompt updates; daily recovery can lag by a day. Missed owner, date or other changes that leave the status unchanged may remain absent.',
      'WorkDocs refresh daily and can be incomplete when they exceed the content limit. Timeline does not replace editing in Monday.com.',
    ],
    limitations: [
      'Initial board activity-log backfill requests the preceding 30 days. Activity-log pages are processed with saved continuation progress; busy boards can require multiple jobs. Older changes are not imported by that backfill.',
      'Scheduled Monday.com board reconciliation runs daily. When a webhook is missing or missed and no targeted sync wakes the source, recoverable lifecycle changes can remain stale for a day.',
      'Polling item keys change only when the normalized lifecycle bucket changes. If both the webhook and activity-log entry for an owner, due-date, rename, or other same-status field change are missed or omitted, daily reconciliation reuses the original immutable row and advances its cursor, so that field-only change can remain permanently absent.',
      'Selected WorkDocs refresh on a daily reconciliation interval, not through board webhooks. Their captured content can therefore lag Monday.com by up to 24 hours.',
      'The source picker lists at most 10,000 boards and 2,500 WorkDocs. Resources beyond those caps cannot be selected.',
      'A WorkDoc refresh reads at most 10,000 blocks. Blocks beyond that limit are omitted on every daily refresh because the current extractor does not persist a block-page continuation.',
      'Monday reconciliation retains the last lifecycle bucket for at most 5,000 item IDs. After an older item is pruned, a missed webhook and activity-log entry followed by a return to a previously captured status can reuse the original immutable key, so polling may omit that transition.',
      'When Monday omits both board type fields, helper-board detection falls back to a name beginning with “Subitems of”. An ordinary user-created board with that prefix can therefore be hidden from the picker.',
      'Missing webhook scopes degrades prompt delivery, but selected-source reconciliation continues more slowly.',
      'Timeline does not edit board values, run automations, assign people, or replace Monday.com workflows.',
    ],
    faqs: [
      {
        question: 'Do I select Monday.com subitem boards separately?',
        answer:
          'No for classic helper boards. Selecting the parent board captures its subitems. Timeline prefers provider type fields, but if Monday omits them, a “Subitems of” name prefix is used as a fallback and can also hide a user-created board with that prefix.',
      },
      {
        question: 'Are updates and replies captured?',
        answer:
          'Yes. Timeline captures item updates and threaded replies for selected boards, subject to the authorizing account’s access.',
      },
      {
        question: 'What if webhook setup fails?',
        answer:
          'Timeline marks webhook delivery as degraded while daily reconciliation continues for activated board sources. Recoverable lifecycle changes can remain stale for a day, but a same-status owner, due-date, rename, or other field-only change can be lost when its activity-log entry is also absent. Admins can still run a manual sync while permissions are fixed.',
      },
      {
        question: 'Will Timeline change our boards?',
        answer:
          'No. Monday.com remains authoritative. Timeline reads selected records and documents into a cited operational chronology.',
      },
    ],
    related: ['slack', 'google-drive', 'sentry'],
  },
  {
    slug: 'sentry',
    providerId: 'sentry',
    name: NATIVE_PROVIDER_LABELS.sentry,
    eyebrow: 'Issue lifecycle becomes incident context',
    hero: 'Follow the incident through the fix.',
    intro:
      'Timeline turns selected Sentry issues, alerts, and releases into incident evidence you can connect to code and team discussion.',
    seoTitle: 'Sentry integration for cited incident history',
    seoDescription:
      'Sync Sentry issue lifecycle, alerts, and releases into The Timeline, with explicit project-scope and recovery limits for cited incident answers.',
    logo: '/connectors/sentry.svg',
    lightLogoTileInDarkMode: true,
    capability: 'Native integration',
    lastReviewed: LAST_REVIEWED,
    captureStatement:
      'Timeline checks selected Sentry organizations or projects and connects captured issue and release evidence to cited incidents. Scheduled checks and webhook delivery use the activated organization or project scope. Ambiguous deliveries are ignored.',
    providerStatement:
      'Sentry remains the monitoring and error-diagnostics system. Timeline does not collect application telemetry on Sentry’s behalf or replace Sentry alerting, traces, performance views, or issue management.',
    diagram: DEMO_CONNECTORS.sentry.diagram,
    exampleQuestions: [
      'What broke after yesterday’s deploy?',
      'Which open issues affected checkout this week?',
      'What release preceded ACME-913?',
      'How was the incident resolved, and where is the code change?',
    ],
    scenario: DEMO_CONNECTORS.sentry.scenario,
    capturedRecords: [
      'Issues entering an open lifecycle state',
      'Resolved lifecycle transitions',
      'Ignored lifecycle transitions',
      'Issue alerts in the selected scope',
      'Release creation activity',
      'Release deployment activity in the selected scope',
    ],
    recipes: [
      {
        title: 'Incident to code fix',
        summary: 'Follow the issue lifecycle through review, CI, and release.',
        sources: ['Sentry', 'GitHub'],
      },
      {
        title: 'Incident communication',
        summary: 'Connect technical state to the response thread and customer impact.',
        sources: ['Sentry', 'Slack'],
      },
      {
        title: 'Affected operations',
        summary: 'Relate an incident to delivery records or customer work in flight.',
        sources: ['Sentry', 'Monday.com'],
      },
    ],
    setup: [
      'Connect your Sentry account in Connections.',
      'Choose individual projects or an organization for all accessible projects there. Timeline applies that choice to polling and webhook delivery.',
      'Have a Timeline team admin activate the shared sources.',
      'Check that activity from a selected project appears on Timeline.',
    ],
    permissions: [
      'Timeline requests org:read, project:read, event:read, event:admin, and team:read.',
      'A confidential OAuth app with a client secret is required; the current adapter does not use a PKCE-only public client.',
      'The integration sees only organizations and projects available to the authorizing Sentry account.',
      'Activated organization/project selections scope capture. Webhook processing rechecks the selection, including queued retries; ambiguous deliveries are ignored.',
      'These credentials are separate from the DSN used to report Timeline’s own application errors.',
    ],
    captureLimits: [
      'Capture follows the selected organization or projects. Ambiguous deliveries are ignored.',
      'Issue and release recovery runs daily. Missed alerts and deployment events cannot be recovered by these checks.',
      'A missed resolve or ignore change may stay absent if the issue has no newer occurrence. Receipt time is not the exact time someone changed an issue.',
      'An error following a release is useful context, not proof that the release caused it.',
    ],
    limitations: [
      'Alert-trigger and release-deployment records are webhook-only. Reconciliation polls issues and release creation, so it cannot recover a missed alert or deployment delivery.',
      'Scheduled Sentry reconciliation runs every 24 hours. Even a recoverable newer occurrence or release creation can remain stale for nearly a day when its webhook is missed.',
      'Webhook capture requires an activated organization or matching project. Deliveries without enough scope information are ignored; selected sources also use reconciliation to recover supported changes.',
      'A missed resolve or ignore webhook for a quiet issue may not be recovered because issue polling advances from last-seen occurrence time, which a state-only action does not update.',
      'Issue lifecycle webhooks record the persisted delivery receipt time, explicitly distinguished from the issue’s original occurrence. Receipt time is not a guarantee of the exact time someone changed the issue.',
      'Distinct persisted issue lifecycle deliveries create distinct immutable records, including repeated resolutions. Retrying the same delivery does not create another record. Identical deliveries without a provider delivery ID may still coalesce.',
      'Polling retains lifecycle state for at most 5,000 issue IDs. After an older resolved issue is pruned, a missed regression webhook can be lost because polling may reuse its original immutable open key.',
      'Deployment records distinguish persisted deliveries for the same release and label their time as receipt time. Retrying a delivery remains idempotent; identical payloads without a provider delivery ID may still coalesce.',
      'Repeated occurrences of an already-open issue coalesce into the existing lifecycle evidence instead of generating a new Timeline event for every occurrence.',
      'The native connector focuses on issue lifecycle, alerts, and releases; it is not a replacement for Sentry traces, replays, dashboards, or performance analysis.',
      'Timeline does not resolve, ignore, assign, or configure alerts in Sentry through this capture path.',
    ],
    faqs: [
      {
        question: 'Does Timeline ingest every Sentry event occurrence?',
        answer:
          'No. Timeline captures meaningful issue lifecycle and release evidence. Repeated occurrences of an already-open issue reuse the same open lifecycle record rather than creating noise.',
      },
      {
        question: 'Can I connect only selected projects?',
        answer:
          'Choose specific projects, or an organization for all accessible projects there. Webhook capture checks that scope again before processing, including retries. An installation alone does not activate other projects.',
      },
      {
        question: 'Is this the same as configuring a Sentry DSN?',
        answer:
          'No. The native source uses Sentry OAuth to read selected project history. A DSN is for sending application telemetry to Sentry and is configured separately.',
      },
      {
        question: 'Can Timeline resolve a Sentry issue?',
        answer:
          'No. Sentry remains authoritative for issue state and monitoring configuration. Timeline records the lifecycle so it can support cited cross-tool answers.',
      },
    ],
    related: ['github', 'slack', 'monday'],
  },
  {
    slug: 'hubspot',
    providerId: 'hubspot',
    name: NATIVE_PROVIDER_LABELS.hubspot,
    eyebrow: 'Deal pipelines',
    hero: 'Follow a HubSpot deal on your board.',
    intro:
      'Select a sales pipeline, review matches to your companies and deals, and choose which Timeline lane each deal stage controls.',
    seoTitle: 'HubSpot integration for one-way deal pipeline sync',
    seoDescription:
      'Import a selected HubSpot pipeline into Timeline. Link existing company and deal records and keep board lanes aligned with deal stages.',
    logo: '/connectors/hubspot.svg',
    lightLogoTileInDarkMode: false,
    capability: 'Native integration',
    lastReviewed: '2026-11-26',
    captureStatement:
      'Timeline captures deal records and associated companies from selected pipelines.',
    providerStatement:
      'HubSpot controls deal stages. Edit a deal in HubSpot to move its synced card.',
    diagram: {
      question: 'Where is the Acme renewal?',
      records: [
        { label: 'Acme renewal', detail: 'Deal associated with Acme', time: 'Monday' },
        { label: 'Proposal', detail: 'Deal entered proposal review', time: 'Tuesday' },
        { label: 'Won', detail: 'HubSpot stage changed to won', time: 'Friday' },
      ],
      answer: 'The renewal reached Won on Friday.',
      citations: ['Renewal deal', 'Proposal update', 'Won update'],
    },
    exampleQuestions: [
      'Which deals changed stage?',
      'Which company is associated with this renewal?',
      'When did the deal reach Won?',
      'Which source explains the card’s lane?',
    ],
    scenario: {
      title: 'Follow a renewal',
      situation: 'Acme already has a company record in Timeline.',
      chronology: [
        'A renewal appears in the selected pipeline.',
        'The team confirms the existing company match.',
        'Moving the deal in HubSpot moves its linked card.',
      ],
      result: 'One company and one renewal deal retain their source history.',
    },
    capturedRecords: [
      'Deal identity and name',
      'HubSpot deal URL',
      'Selected pipeline',
      'Current deal stage',
      'Associated company identities and names',
      'Observed departures from the selected pipeline',
    ],
    recipes: [
      {
        title: 'Import existing deals',
        summary: 'Choose a pipeline and preview the deals it contains.',
        sources: ['HubSpot'],
      },
      {
        title: 'Reuse a company',
        summary: 'Confirm the existing company when reviewing an import.',
        sources: ['HubSpot', 'Timeline companies'],
      },
      {
        title: 'Follow a stage change',
        summary: 'Map the deal stage to a board lane during setup.',
        sources: ['HubSpot', 'Timeline boards'],
      },
    ],
    setup: [
      'Connect your HubSpot account in Connections.',
      'Share a deal pipeline and activate it for team capture.',
      'Choose Import and keep in sync and select a board.',
      'Review matches and lane mappings, then confirm the import.',
    ],
    permissions: [
      'A member authorizes read access to deals and companies.',
      'The connection owner selects which pipelines to share.',
      'A team admin enables a board import.',
      'Timeline writes synced fields inside the selected workspace.',
    ],
    captureLimits: [
      'Only selected deal pipelines and authorized company context are included.',
      'Synchronization is one-way: Timeline reads HubSpot and does not write deal changes back.',
      'Imports require matching deals and mapping pipeline stages to board lanes. Review those choices before confirming.',
    ],
    limitations: [
      'The first import covers current deals and stages. History starts when Timeline observes the pipeline.',
      'Contacts, tickets and CRM notes fall outside this import.',
      'Deals that leave the pipeline keep their card and history.',
    ],
    faqs: [
      {
        question: 'Can I use HubSpot Free?',
        answer: 'A deal pipeline on HubSpot Free is sufficient for this workflow.',
      },
      {
        question: 'Does connecting HubSpot populate a board?',
        answer:
          'Choose a board, review the import and confirm before Timeline applies board updates.',
      },
      {
        question: 'Where do I move a synced deal?',
        answer:
          'Change its stage in HubSpot, or stop syncing its stage to move the Timeline card yourself.',
      },
      {
        question: 'What if a company already exists?',
        answer:
          'Review the proposed company match and link it once. Subsequent imports reuse the confirmed identity.',
      },
    ],
    related: ['github', 'linear', 'monday'],
  },
] as const;

export const INDEXABLE_CONNECTOR_ROUTES: readonly ConnectorRouteSummary[] = CONNECTORS.map(
  (connector) => ({
    path: `/integrations/${connector.slug}`,
    slug: connector.slug,
    providerId: connector.providerId,
    name: connector.name,
    capability: 'native',
    indexable: true,
    lastReviewed: connector.lastReviewed,
    description: connector.seoDescription,
  }),
);

export const CONNECTOR_DIRECTORY_SUMMARY = {
  path: '/integrations' as const,
  indexable: true as const,
  native: INDEXABLE_CONNECTOR_ROUTES,
  planned: {
    indexable: false as const,
    routePolicy: 'Disclose the tier in the directory without publishing planned connector routes.',
  },
};

export function getConnectorCapabilityTiers(catalog: readonly CatalogEntry[] = listCatalog()): {
  nativeProviders: string[];
  plannedProviders: string[];
} {
  const tiers = {
    nativeProviders: [] as string[],
    plannedProviders: [] as string[],
  };

  for (const entry of catalog) {
    if (entry.kind === 'native' && entry.ingestStatus === 'implemented') {
      tiers.nativeProviders.push(entry.label);
    }
    if (entry.status === 'coming_soon') tiers.plannedProviders.push(entry.label);
  }

  return tiers;
}

export function findConnector(slug: string): ConnectorContent | undefined {
  return CONNECTORS.find((connector) => connector.slug === slug);
}

export function findConnectorByName(name: string): ConnectorContent | undefined {
  return CONNECTORS.find((connector) => connector.name === name);
}

export const CONNECTOR_SLUGS = CONNECTORS.map((connector) => connector.slug);
