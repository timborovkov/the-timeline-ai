import { SEO_GUIDES } from '@/components/marketing/editorial/seo-guides';
import { WORKFLOW_GUIDES } from '@/components/marketing/editorial/workflow-guides';
import type { MarketingMoreLink } from '@/components/marketing/editorial-more';
import { PUBLIC_DEMO_STORY } from '@/components/marketing/public-demo-story';
import type { MarketingScreenshotSlot } from '@/components/marketing/screenshot-slot';

export const EDITORIAL_PUBLICATION_NAME = 'How Timeline works';

export const GUIDES_ROUTE = '/guides' as const;

export const HOW_IT_WORKS_ROUTE = '/how-it-works' as const;

export const HOW_IT_WORKS_FLOW_SHOT = {
  file: '11-timeline-dark.png',
  alt: 'The Timeline chronology with messages, notes, documents and code activity in order.',
  caption:
    'Selected conversations, email, calls and synced tools land on one chronology, each with who said it, where and when.',
} as const satisfies MarketingScreenshotSlot;

export const HOW_IT_WORKS_EVIDENCE_SHOT = {
  file: '15-timeline-meeting-dark.png',
  alt: 'A captured meeting on the chronology with its transcript attached.',
  caption:
    'A call joins the same record as chat and email, so an answer can cite the transcript beside the messages that followed it.',
} as const satisfies MarketingScreenshotSlot;

export const HOW_IT_WORKS_SCREENSHOTS = [
  HOW_IT_WORKS_FLOW_SHOT,
  HOW_IT_WORKS_EVIDENCE_SHOT,
] as const;

export const NATIVE_EDITORIAL_PROVIDERS = [
  'GitHub',
  'Linear',
  'Google Drive',
  'Monday.com',
  'Slack',
  'Sentry',
] as const;

export const GUIDE_ROUTES = {
  slackAndDrive: '/guides/search-slack-and-google-drive-together',
  weeklyEngineeringUpdates: '/guides/weekly-engineering-updates-from-slack-linear-and-github',
  sentryReleaseIncidents: '/guides/connect-sentry-incidents-to-releases-discussions-and-fixes',
  dailyUpdates: '/guides/automate-daily-team-updates-in-slack',
  actionItems: '/guides/track-action-items-meetings-slack-email',
  projectHandover: '/guides/software-project-handover-checklist-template',
  slackSummaries: '/guides/summarize-slack-channels',
  decisionLog: '/guides/decision-log-template',
  telegramSummaryBot: '/guides/telegram-summary-bot-for-work-groups',
  telegramVsSlack: '/guides/telegram-vs-slack-for-work',
  companyBrain: '/guides/what-is-a-company-brain',
  claudeCodeMemory: '/guides/shared-team-memory-for-claude-code',
} as const;

export type GuideRoute = (typeof GUIDE_ROUTES)[keyof typeof GUIDE_ROUTES];
type GuideSlug = GuideRoute extends `/guides/${infer Slug}` ? Slug : never;
export const EDITORIAL_CAPTURE_SURFACES = ['Telegram'] as const;
type EditorialCaptureSurface = (typeof EDITORIAL_CAPTURE_SURFACES)[number];
type EditorialGuideSource = NativeEditorialProvider | EditorialCaptureSurface;
type EditorialSource =
  EditorialGuideSource | 'Email' | 'Meetings' | 'Documents' | 'Notion' | 'HubSpot';

type NativeEditorialProvider = (typeof NATIVE_EDITORIAL_PROVIDERS)[number];

interface EditorialSourceBoundary {
  provider: EditorialSource;
  role: string;
  includes: string;
  boundary: string;
  more?: MarketingMoreLink;
}

interface EditorialWorkflowStep {
  index: string;
  title: string;
  body: string;
  output: string;
  more?: MarketingMoreLink;
}

interface EditorialDiagramSource {
  provider: EditorialSource;
  stamp: string;
  signal: string;
}

export interface EditorialDiagram {
  label: string;
  query: string;
  sources: readonly EditorialDiagramSource[];
  chronology: readonly string[];
  answerTitle: string;
  answerBody: string;
  citations: readonly string[];
}

interface EditorialFaq {
  question: string;
  answer: string;
  more?: MarketingMoreLink;
}

export interface EditorialComparison {
  title: string;
  intro: string;
  columns: readonly string[];
  rows: readonly {
    feature: string;
    cells: readonly string[];
  }[];
}

export interface EditorialFieldGuide {
  heading: string;
  intro: string;
  items: readonly { label: string; body: string }[];
}

export interface EditorialExampleTable {
  heading: string;
  intro: string;
  caption: string;
  columns: readonly string[];
  rows: readonly (readonly string[])[];
}

export interface EditorialGuide {
  slug: GuideSlug;
  route: GuideRoute;
  title: string;
  shortTitle: string;
  summary: string;
  machineSummary: string;
  topics: readonly string[];
  nativeConnectors: readonly EditorialGuideSource[];
  answer: {
    title: string;
    body: string;
    checklist: readonly string[];
  };
  context: readonly string[];
  contextHeading: string;
  fields?: EditorialFieldGuide;
  exampleTable?: EditorialExampleTable;
  comparison: EditorialComparison;
  workflowHeading: string;
  workflowIntro: string;
  workflow: readonly EditorialWorkflowStep[];
  diagram: EditorialDiagram;
  boundaries: readonly EditorialSourceBoundary[];
  interpretation: {
    title: string;
    body: readonly string[];
  };
  limitations: readonly string[];
  faqs: readonly EditorialFaq[];
  relatedRoutes: readonly GuideRoute[];
  screenshots?: readonly MarketingScreenshotSlot[];
  cta: {
    title: string;
    body: string;
    label: string;
    href: '/sign-up';
  };
  ctaSourceIntent?: 'slack' | 'telegram';
}

export const EDITORIAL_GUIDES: readonly EditorialGuide[] = [
  {
    slug: 'search-slack-and-google-drive-together',
    route: GUIDE_ROUTES.slackAndDrive,
    title: 'How to search Slack and Google Drive together',
    shortTitle: 'Search Slack and Drive together',
    summary:
      'Slack search and Drive search stay separate. Connect both to The Timeline, then ask one cited question across the captured conversation and the current file.',
    machineSummary:
      'Connect selected Slack channels and Google Drive sources to The Timeline, confirm capture, then ask one bounded question whose citations point at the message or file that supports each claim.',
    topics: ['cross-tool search', 'Slack search', 'Google Drive search', 'cited answers'],
    nativeConnectors: ['Slack', 'Google Drive'],
    answer: {
      title: 'Ask one record that already holds both sources.',
      body: 'Slack search finds the thread. Drive search finds the file. Neither one sees the other. Connect the channels and Drive sources you can share, wait until a known message or file change appears in The Timeline, then ask who agreed, which document is current, and what is still open. The answer cites each source instead of blending them.',
      checklist: [
        'Connect the Slack channels and Drive sources that hold the project.',
        'Confirm a known message or Drive change appears in The Timeline before asking.',
        'Ask for a decision, owner, change, or unresolved question, with dates.',
        'Open every citation before you treat the answer as settled.',
      ],
    },
    context: [
      'A launch decision often lands in Slack while the wording that people will follow lives in a Doc. Searching either tool alone can look complete and still miss the change that made it current.',
      'The Timeline keeps those sources distinct, orders them by time, and lets Ask cite both. It is not a second Slack search box and not a Drive archive of every past file.',
    ],
    contextHeading: 'The decision is in Slack. The current wording is in Drive.',
    comparison: {
      title: 'Three ways to search Slack and Drive together',
      intro:
        'Pick the path that matches the question. The Timeline is the path that keeps citations attached.',
      columns: ['Search each app', 'Enterprise search', 'The Timeline'],
      rows: [
        {
          feature: 'What you get',
          cells: [
            'Two result lists you reconcile by hand',
            'Hits across a large app catalog',
            'One cited answer over captured sources',
          ],
        },
        {
          feature: 'History',
          cells: [
            'Whatever each app already indexed',
            'Permission-aware retrieval across connected apps',
            'Slack after activation; Drive after the changes cursor, not a backfill of every file',
          ],
        },
        {
          feature: 'Authority',
          cells: [
            'You decide which hit is current',
            'Ranked files and messages',
            'Citations you can open; conflicts stay visible',
          ],
        },
        {
          feature: 'Best for',
          cells: [
            'A known message or file',
            'Finding a document across many apps',
            'A project question that needs both conversation and the current brief',
          ],
        },
      ],
    },
    workflowHeading: 'Connect the two sources, then ask.',
    workflowIntro: 'Each step leaves something you can inspect before Ask adds interpretation.',
    workflow: [
      {
        index: '01',
        title: 'Set the evidence boundary',
        body: 'Start with one real project. Select the Slack channels where the work is discussed, then review the current Drive connector selection options before activating its sources. A project name in a question narrows retrieval; it is not a capture-permission boundary.',
        output: 'A named project scope inside explicit Slack and Drive sources.',
      },
      {
        index: '02',
        title: 'Check the captured work record',
        body: 'Slack messages, threads, edits, reactions, and shared-file signals from selected channels become source events. Drive contributes selected CRM-relevant changes after a quiet editing window. Activation starts a changes cursor; historical files are not enumerated, and the first observation establishes a baseline without writing an event. It is not a document archive or a record of every intermediate edit.',
        output: 'Separate, time-addressable evidence captured after activation.',
      },
      {
        index: '03',
        title: 'Ask a question with edges',
        body: 'Name the project, the date range, and the kind of answer you need. “What changed in the launch plan since Monday, who agreed to it, and which document is current?” is stronger than “What is happening with launch?”',
        output: 'A query that can be checked against a finite body of evidence.',
      },
      {
        index: '04',
        title: 'Read chronology before confidence',
        body: 'Look for the order of events: an early Slack proposal, a later document revision, and any follow-up that confirms or rejects it. Search balances relevance and freshness, but a later message is not automatically more authoritative than an approved document. Keep the accepted record separate from proposed changes awaiting approval.',
        output: 'A defensible sequence instead of a relevance-ranked pile.',
      },
      {
        index: '05',
        title: 'Inspect and share the answer',
        body: 'Open the citations for consequential claims. If a source is missing or the evidence conflicts, narrow the question or add the missing approved source before sharing the result.',
        output: 'A cited answer with visible gaps, ready for human review.',
      },
    ],
    diagram: PUBLIC_DEMO_STORY.editorial.slackAndDrive,
    boundaries: [
      {
        provider: 'Slack',
        role: 'Conversation and decision trail',
        includes:
          'Messages, threads, edits, reactions, and file-sharing signals from selected channels.',
        boundary:
          'A connection owner shares channels and a team admin activates them. After capture, Timeline event visibility, not each viewer’s Slack membership, controls who can retrieve the evidence.',
      },
      {
        provider: 'Google Drive',
        role: 'Durable document context',
        includes:
          'Selected CRM-relevant edits to Docs, Sheets, Slides, PDF, and Word files, plus captured comment, reply, and sharing signals.',
        boundary:
          'Drive capture waits for about 15 minutes of quiet editing, at most one hour per burst; missed notifications are recovered about once a day. Unsupported files and files over 20 MB are skipped. Check the connector page for selection and relevance limits; upload a needed document directly if its content is missing.',
      },
    ],
    interpretation: {
      title: 'Treat authority and recency as separate questions.',
      body: [
        'A newer Slack message may explain why a document should change, but it does not by itself prove that the approved document changed. A revised file may be current, but it may not capture the dissent or unresolved question around it.',
        'Ask Timeline to name conflicts and identify which source supports each claim. The human reviewing the answer still decides whether a conversation, a signed-off document, or another source is authoritative for the decision at hand.',
      ],
    },
    limitations: [
      'Ask searches captured, visible sources, not every Slack channel or Drive folder.',
      'Drive does not backfill older files. Upload a needed document if it is missing.',
      'A cited answer can show disagreement. It cannot approve a change.',
      'Sync can lag the moment a message or file changes.',
    ],
    faqs: [
      {
        question: 'Does this replace Slack or Google Drive search?',
        answer:
          'No. Provider search is still useful when you know the exact message or file you need. This workflow is for questions whose answer depends on evidence spread across both systems and whose claims need citations.',
      },
      {
        question: 'Can Timeline see every Slack channel and Drive folder after I connect?',
        answer:
          'Connection alone does not make every file searchable. The connector page explains the current selectable sources and capture boundaries; a connection owner shares sources and a team admin activates them. Once evidence is captured, Timeline’s team, private, or specific-user visibility determines who can retrieve it; Timeline does not mirror each viewer’s provider membership.',
      },
      {
        question: 'What if Slack and the document disagree?',
        answer:
          'Ask the answer to show the conflict, the timestamps, and the source of each claim. Do not ask the model to choose an authority rule that your team has not defined.',
      },
    ],
    relatedRoutes: [GUIDE_ROUTES.weeklyEngineeringUpdates, GUIDE_ROUTES.slackSummaries],
    screenshots: [
      {
        file: '12-timeline-slack-dark.png',
        alt: 'Timeline filtered to Slack captures from selected channels.',
        caption:
          'Selected Slack conversation lands on the chronology first. Drive files join the same record when the connector captures them; the answer cites each source instead of blending them.',
      },
    ],
    cta: {
      title: 'Ask Slack and Drive as one record.',
      body: 'Connect one channel and one Drive source, ask a question you can already verify, and open every citation.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'slack',
  },
  {
    slug: 'weekly-engineering-updates-from-slack-linear-and-github',
    route: GUIDE_ROUTES.weeklyEngineeringUpdates,
    title: 'Engineering status update template: examples from Slack, Linear, and GitHub',
    shortTitle: 'Build engineering updates',
    summary:
      'Compile a weekly engineering update from Slack, Linear, and GitHub in four sections: outcomes, decisions, blockers, and next commitments. The Timeline drafts it from captured evidence; the project owner still reviews it.',
    machineSummary:
      'Connect selected Slack channels, Linear teams, and GitHub repositories, then ask The Timeline for a four-part engineering update that cites issue movement, merges, releases, and discussion, and lists mismatches for human review.',
    topics: ['project update', 'engineering status', 'project reporting', 'delivery evidence'],
    nativeConnectors: ['Slack', 'Linear', 'GitHub'],
    answer: {
      title: 'Write four sections. Let each tool keep its job.',
      body: 'Slack holds decisions and blockers. Linear holds planned work and status. GitHub holds review, merge, release, and CI. Ask The Timeline for outcomes, decisions, blockers, and next commitments, each with a citation. Distinguish a merge from a release, and a Linear Done from a customer outcome. The project owner reviews the draft before it goes out.',
      checklist: [
        'Map one project to its Slack channels, Linear teams, and repositories.',
        'Fix a date range and timezone.',
        'Ask for outcomes, decisions, blockers, and next commitments, with citations.',
        'Keep mismatches visible: tracker versus merge versus discussion.',
      ],
    },
    context: [
      'A useful update is not a dump of every comment and commit. It explains what changed in the project, what evidence supports that, and where Slack, Linear, and GitHub disagree.',
      'Connect those three sources to The Timeline so Ask can draft the same four sections every week, with links back to the thread, issue, and pull request.',
    ],
    contextHeading: 'A weekly update needs more than a Slack recap.',
    comparison: {
      title: 'What belongs in the update',
      intro:
        'Keep the four sections stable. The Timeline fills them from captured evidence instead of a status meeting.',
      columns: ['Activity dump', 'The Timeline draft'],
      rows: [
        {
          feature: 'Outcomes',
          cells: [
            'Every merged pull request, regardless of release',
            'Verified results, with merge and release kept distinct',
          ],
        },
        {
          feature: 'Decisions',
          cells: ['Buried in a long Slack recap', 'The choice, who confirmed it, and the source'],
        },
        {
          feature: 'Blockers',
          cells: ['Implied by comment volume', 'Impact, owner, and the message that named it'],
        },
        {
          feature: 'Next commitments',
          cells: ['A hope for next week', 'Action, owner, and agreed date, or unknown'],
        },
      ],
    },
    workflowHeading: 'Build a week you can audit.',
    workflowIntro:
      'Map the sources, fix the window, draft the four sections, then review exceptions.',
    workflow: [
      {
        index: '01',
        title: 'Define the project map',
        body: 'Write down the channels, Linear teams, and GitHub repositories that describe the same body of work. Include the Linear project name and stable public keys in the query when similarly named initiatives share a selected team.',
        output: 'One cross-system scope that refers to the same project.',
      },
      {
        index: '02',
        title: 'Fix the reporting window',
        body: 'Use explicit dates and the team timezone. “From 3 November 09:00 to 4 November 09:00” is auditable; “recently” becomes ambiguous around weekends, distributed teams and scheduled delivery.',
        output: 'A repeatable temporal boundary.',
      },
      {
        index: '03',
        title: 'Assign each source a job',
        body: 'Use Slack for decisions, risks, and commitments; Linear for issue and project movement; GitHub for pull requests, reviews, comments, default-branch commits, releases, and workflow results. Evidence can cross those roles, but the distinction prevents a merge from being mistaken for an outcome.',
        output: 'A source-aware evidence plan.',
      },
      {
        index: '04',
        title: 'Generate a four-part draft',
        body: 'Ask for outcomes, decisions, blockers, and next commitments. Require a citation on each concrete claim and a separate mismatch list for items whose states differ across Linear, GitHub, or Slack.',
        output: 'A concise draft that preserves traceability.',
      },
      {
        index: '05',
        title: 'Review the exceptions',
        body: 'Check merged work that was not released, completed Linear issues with no matching implementation evidence, and Slack commitments with no owner or due date. Use the auto-updating work record and daily update as starting points, then inspect the source evidence for the reporting window. Label proposed task or record changes as pending until accepted.',
        output: 'A short list of reporting risks and missing evidence.',
      },
      {
        index: '06',
        title: 'Publish with a human owner',
        body: 'The project owner removes noise, confirms interpretations, and keeps citations attached. The update should say “no evidence found” when a section is empty rather than manufacturing progress.',
        output: 'A reviewed update that can survive follow-up questions.',
      },
    ],
    diagram: PUBLIC_DEMO_STORY.editorial.weeklyEngineering,
    boundaries: [
      {
        provider: 'Slack',
        role: 'Decisions, blockers, and commitments',
        includes: 'Selected-channel messages, threads, edits, reactions, and shared-file signals.',
        boundary:
          'A discussion is evidence that something was said, not proof that the work shipped or a decision was approved.',
      },
      {
        provider: 'Linear',
        role: 'Declared plan and work state',
        includes: 'Issue updates, comments, status changes, assignees, priorities, and projects.',
        boundary:
          'A Linear status reflects the tracker. Initial sync captures current fields, not earlier transitions; without webhooks, reconciliation can lag by nearly six hours. It does not prove that code was released or that users received the outcome.',
      },
      {
        provider: 'GitHub',
        role: 'Implementation and delivery evidence',
        includes:
          'Pull requests, reviews, review comments, issues, conversation comments, default-branch commits, releases, and workflow runs from selected repositories.',
        boundary:
          'Native commit polling follows the repository’s default branch; feature- or release-branch commits may be absent until they reach another captured surface. A merge or passing workflow is not automatically a production deployment, customer outcome, or completed rollout.',
      },
    ],
    interpretation: {
      title: 'Report state transitions, not activity volume.',
      body: [
        'Ten comments and five commits can be noise. One approved decision, one released change, or one newly discovered blocker can be the whole update. Ask for changes in project state and the evidence behind them rather than a digest of everything that happened.',
        'When the systems disagree, preserve the disagreement. “Linear says Done; GitHub shows a merge; Slack says release is blocked” is a more useful update than choosing whichever status looks most complete.',
      ],
    },
    limitations: [
      'The update is only as complete as the selected channels, Linear teams, and repositories; project names narrow retrieval inside that source boundary.',
      'Timeline can show that an event occurred; it cannot infer customer impact without customer-impact evidence.',
      'Naming and linking conventions improve cross-system retrieval, but the guide does not assume automatic one-to-one issue and pull-request linkage.',
      'Commit polling follows each selected repository’s default branch; use pull-request, release, workflow, or discussion evidence for changes that have not reached it.',
      'Late comments, delayed sync, and work recorded after the reporting cutoff belong in the next update or a clearly marked revision.',
      'A generated update remains a draft until a human owner confirms the interpretation and audience.',
    ],
    faqs: [
      {
        question: 'Should the update list every completed issue and merged pull request?',
        answer:
          'Usually not. Lead with changes that affect the project state, then link to detailed evidence for readers who need the full activity trail.',
      },
      {
        question: 'What if Linear says Done but GitHub has no matching change?',
        answer:
          'Keep it in the mismatch list. The issue may represent non-code work, the repository may be outside the selected scope, or the tracker may be ahead of delivery evidence. The update should not guess.',
      },
      {
        question: 'Can this be used for a non-engineering project?',
        answer:
          'Yes, if the connected sources match the work. The reporting contract still holds: outcomes, decisions, blockers, and commitments, each supported by visible evidence.',
      },
    ],
    relatedRoutes: [
      GUIDE_ROUTES.dailyUpdates,
      GUIDE_ROUTES.projectHandover,
      GUIDE_ROUTES.sentryReleaseIncidents,
    ],
    screenshots: [
      {
        file: '11-timeline-dark.png',
        alt: 'Work record mixing GitHub pull-request activity with Slack and Telegram conversation.',
        caption:
          'GitHub pull-request activity sits on the same chronology as Slack and Telegram conversation, so a weekly update can cite shipped work next to the discussion that explained it.',
      },
    ],
    cta: {
      title: 'Draft next week’s update from the record.',
      body: 'Connect the Slack channels, Linear team, and repositories for one project. Generate the four sections, then check every sentence against its citations.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'slack',
  },
  {
    slug: 'connect-sentry-incidents-to-releases-discussions-and-fixes',
    route: GUIDE_ROUTES.sentryReleaseIncidents,
    title: 'How to connect Sentry incidents to releases, discussions, and fixes',
    shortTitle: 'Connect incidents to releases and fixes',
    summary:
      'Build an incident chronology from Sentry, nearby GitHub delivery, and the Slack response thread. The Timeline lays the sources in order and keeps correlation, hypothesis, and confirmed cause distinct.',
    machineSummary:
      'Use a Sentry issue or release as a time anchor in The Timeline, retrieve nearby GitHub pull requests, default-branch commits, releases, and workflow results plus selected Slack discussion, and produce a cited incident chronology that labels causal confidence.',
    topics: ['incident timeline', 'Sentry release', 'root cause evidence', 'post-incident review'],
    nativeConnectors: ['Sentry', 'GitHub', 'Slack'],
    answer: {
      title: 'Put detection, delivery, and the response on one chronology.',
      body: 'Start with the captured Sentry issue and nearby release. Add GitHub pull requests, default-branch commits, releases, and workflow results in the same window, plus the Slack thread where responders coordinated. The Timeline orders that evidence. Call something the cause only when the record confirms it; otherwise label it a correlation or a hypothesis.',
      checklist: [
        'Name the Sentry project, issue, release, and investigation window.',
        'Separate detection, suspected change, mitigation, fix, and verification.',
        'Use GitHub and Slack to explain the response, not to overwrite Sentry facts.',
        'State causal confidence in words and cite the evidence.',
      ],
    },
    context: [
      'The first plausible commit is not automatically the cause. Sentry shows issue lifecycle and releases. GitHub shows what shipped. Slack shows what responders believed and did. The Timeline puts those records in time order so the dossier can stay honest.',
      'Proximity narrows candidates. Confirmation still needs a reproduced failure, a targeted fix followed by recovery, or another validation the team recorded.',
    ],
    contextHeading: 'An incident is not a Sentry issue plus a Slack thread.',
    comparison: {
      title: 'What the evidence can prove',
      intro:
        'Keep the vocabulary visible. The Timeline will not invent a root cause from a nearby release.',
      columns: ['Looks related', 'The Timeline dossier'],
      rows: [
        {
          feature: 'Sentry near a release',
          cells: ['Treated as the cause', 'Correlation until confirmation exists'],
        },
        {
          feature: 'A merged pull request',
          cells: ['Assumed to be the fix', 'Delivery evidence, cited next to recovery'],
        },
        {
          feature: 'A Slack hypothesis',
          cells: ['Rewritten as fact', 'What the team believed at that time'],
        },
        {
          feature: 'Recovery',
          cells: ['Implied by a resolved issue', 'Named mitigation, delivery, and verification'],
        },
      ],
    },
    workflowHeading: 'Build the incident account in order.',
    workflowIntro:
      'Anchor the window, lay out Sentry facts, add delivery and response, then label confidence.',
    workflow: [
      {
        index: '01',
        title: 'Fix the incident anchor',
        body: 'Start with a Sentry issue key, project, and release when available. Set the window wide enough to include the suspected deployment and narrow enough that unrelated work does not dominate retrieval.',
        output: 'One issue-centered investigation window.',
      },
      {
        index: '02',
        title: 'Lay out the Sentry facts',
        body: 'Record the issue state, captured last-seen time, recurrence or resolution state, affected-user or event counts when present, and nearby Sentry releases. Treat these as observability facts, not a first-observation or root-cause conclusion.',
        output: 'A factual captured-observation and lifecycle spine.',
      },
      {
        index: '03',
        title: 'Add delivery evidence',
        body: 'Retrieve GitHub changes in the same window: pull requests, reviews, default-branch commits, releases, and workflow runs. Look for explicit references to the issue, affected component, release version, rollback, or fix.',
        output: 'A bounded set of candidate changes and delivery events.',
      },
      {
        index: '04',
        title: 'Add the response narrative',
        body: 'Bring in the selected Slack thread or channel where responders discussed symptoms, hypotheses, mitigations, owners, and verification. Preserve revisions in understanding rather than rewriting the thread as if the team knew the answer from the start.',
        output: 'A decision and coordination trail.',
      },
      {
        index: '05',
        title: 'Classify every conclusion',
        body: 'Mark links as confirmed, likely, or unknown. “Confirmed” needs explicit support. Temporal proximity alone belongs under “likely” or “unknown,” even when one change looks suspicious.',
        output: 'An incident account with visible epistemic boundaries.',
      },
      {
        index: '06',
        title: 'Close with verification',
        body: 'End the chronology with the mitigation or fix, the delivery event, and the evidence used to confirm recovery. Keep follow-up work separate from the resolved incident state. Add response notes as evidence. Check the history for applied changes and Approvals for exceptions that need a decision.',
        output: 'A cited handoff or post-incident dossier.',
      },
    ],
    diagram: PUBLIC_DEMO_STORY.editorial.sentryIncident,
    boundaries: [
      {
        provider: 'Sentry',
        role: 'Detection, issue lifecycle, and release anchor',
        includes:
          'Issue updates, resolved or regressed states, issue counts and affected-user counts when present, and Sentry releases from selected projects.',
        boundary:
          'Polled issue events use Sentry’s last-seen time when present and do not preserve a separate first-seen timestamp. Lifecycle webhook records use delivery receipt time, not the exact time of the state change. Alerts and release deployments are webhook-only; daily reconciliation cannot recover those missed deliveries. This evidence does not replace debugging or reproduction; an issue near a release is correlation, not proof of causation.',
      },
      {
        provider: 'GitHub',
        role: 'Change, review, and delivery trail',
        includes:
          'Pull requests, reviews, review comments, default-branch commits, releases, and workflow runs from selected repositories.',
        boundary:
          'Native commit polling follows the repository’s default branch. The selected history may also omit feature-branch, infrastructure, configuration, feature-flag, or third-party changes captured nowhere else.',
      },
      {
        provider: 'Slack',
        role: 'Human observation and response decisions',
        includes: 'Messages and threads from selected incident or engineering channels.',
        boundary:
          'Responder statements are valuable evidence of what the team believed and did. They are not automatically verified technical facts.',
      },
    ],
    interpretation: {
      title: 'Use a confidence vocabulary the reader can challenge.',
      body: [
        'Confirmed means the cited evidence directly supports the link: for example, a reproduced failure in the changed code path and recovery after a targeted fix. Likely means several independent signals align but one confirming step is missing. Unknown means the available record cannot distinguish among plausible causes.',
        'This vocabulary makes the dossier useful during the incident and honest afterward. It also exposes the next evidence-gathering step instead of burying uncertainty under polished prose.',
      ],
    },
    limitations: [
      'The Timeline organizes captured evidence. It is not a debugger.',
      'Polled Sentry issues use last-seen time, not a separately preserved first observation.',
      'A release next to an issue is correlation, not proof of cause.',
      'GitHub commit polling follows the selected repository’s default branch.',
    ],
    faqs: [
      {
        question: 'Can Timeline automatically identify the commit that caused an incident?',
        answer:
          'Not as a guaranteed fact. It can place captured pull requests, default-branch commits, releases, issue activity, and discussion into one cited chronology. A confirmed causal link still needs supporting technical evidence, and uncaptured branch history remains outside that account.',
      },
      {
        question: 'Should every incident have a Slack channel?',
        answer:
          'No. Use the response surface your team actually uses. If the decision trail lives elsewhere and is not captured, the dossier should say that the coordination evidence is incomplete.',
      },
      {
        question: 'What belongs in the final incident account?',
        answer:
          'Detection, impact evidence that is actually available, the changing hypotheses, mitigation, confirmed or likely cause, fix, recovery evidence, and separately listed follow-up work. Every factual claim should remain traceable to a source.',
      },
    ],
    relatedRoutes: [GUIDE_ROUTES.weeklyEngineeringUpdates],
    screenshots: [
      {
        file: '11-timeline-dark.png',
        alt: 'The Timeline chronology with messages, notes, documents and code activity in order.',
        caption:
          'Detection, delivery, and the response thread sit on one chronology, so an incident account can cite each source instead of flattening them into a single narrative.',
      },
      {
        file: '32-ask-handoff-dark.png',
        alt: 'Ask handoff brief with numbered citations and a source card.',
        caption:
          'Ask can assemble the incident window, then every factual claim stays attached to a source you can open.',
      },
    ],
    cta: {
      title: 'Rebuild one incident on the chronology.',
      body: 'Connect a Sentry project, its repository, and the response channel. Start with an incident you already understand, then compare the dossier with the original evidence.',
      label: 'Start free',
      href: '/sign-up',
    },
    ctaSourceIntent: 'slack',
  },
  ...WORKFLOW_GUIDES,
  ...SEO_GUIDES,
] as const;

export function findEditorialGuide(slug: string): EditorialGuide | undefined {
  return EDITORIAL_GUIDES.find((guide) => guide.slug === slug);
}

export function findEditorialGuideByRoute(route: GuideRoute): EditorialGuide {
  const guide = EDITORIAL_GUIDES.find((candidate) => candidate.route === route);
  if (!guide) throw new Error(`Editorial guide not found for route: ${route}`);
  return guide;
}

export const EDITORIAL_MACHINE_SUMMARIES = [
  {
    route: HOW_IT_WORKS_ROUTE,
    title: EDITORIAL_PUBLICATION_NAME,
    kind: 'how-it-works',
    summary:
      'A practical explanation of how Timeline turns selected source records into chronology and cited answers, with practical cross-tool walkthroughs.',
    topics: ['operational memory', 'evidence', 'cited answers', 'cross-tool workflows'],
  },
  {
    route: GUIDES_ROUTE,
    title: 'Guides',
    kind: 'guide-index',
    summary:
      'Practical guides for daily updates, action items, project handovers, Slack recaps, Telegram work-group capture, decision logs, company brain, shared agent memory, engineering reports and incident reviews.',
    topics: ['guides', 'cited answers', 'cross-tool workflows'],
  },
  ...EDITORIAL_GUIDES.map((guide) => ({
    route: guide.route,
    title: guide.title,
    kind: 'walkthrough',
    summary: guide.machineSummary,
    topics: [...guide.topics],
    nativeConnectors: [...guide.nativeConnectors],
  })),
] as const;

export const EDITORIAL_CANONICAL_ROUTES = EDITORIAL_MACHINE_SUMMARIES.map((entry) => entry.route);

/** Shared visible FAQ, structured data, and machine-readable explanation. */
export const EVIDENCE_FRESHNESS_FAQS = [
  {
    question: 'What happens when sources disagree?',
    answer:
      'The Timeline can surface disagreements in retrieved or linked evidence with citations. It distinguishes the current record from proposed changes awaiting review. Search is bounded: it does not guarantee detection of every contradiction.',
  },
  {
    question: 'Does the newest message always win?',
    answer:
      'No. Search balances relevance and freshness across conversations, email, meetings, integrations and documents. A recent Telegram correction can help explain an older email, but dates alone do not establish truth. Undated uploads and website observations receive a smaller freshness boost.',
  },
  {
    question: 'Can new evidence change an existing record?',
    answer:
      'Yes. Newer explicit evidence can update an earlier manually set default when the workspace policy and field rules allow it. Replaying older activity does not roll back the current record. Applied changes remain visible in history.',
  },
  {
    question: 'Do pending changes affect the accepted record?',
    answer:
      'No. Answers can mention a pending proposal, clearly labelled as pending, while showing the current record. Approval-backed changes take effect only after acceptance; existing provider-owned field rules still apply.',
  },
] as const;
