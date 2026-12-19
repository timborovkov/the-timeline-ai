/**
 * The illustrative login example for the homepage and tour, plus related
 * fictional examples used by provider pages.
 */
export const PUBLIC_DEMO_STORY = {
  organization: 'Acme',
  project: 'Acme rollout',
  people: {
    implementationLead: { name: 'Priya Shah', role: 'Implementation lead' },
    productLead: { name: 'Maya Chen', role: 'Product lead' },
  },
  identifiers: {
    linearIssue: 'ENG-241',
    pullRequest: 'PR #482',
    workflow: 'CI #1602',
    release: 'v2.8.0',
    sentryIssue: 'ACME-913',
  },
  landing: {
    events: [
      {
        id: '01',
        day: 'Monday',
        dateTime: '2026-11-23T09:14:00-05:00',
        time: '9:14 AM',
        source: 'Meeting / Pilot call',
        shortSource: 'Meeting',
        title: 'Pilot stays on CSV import',
        detail:
          'On the call, the team and the customer agree to keep the pilot on CSV import until the customer confirms its field mapping. Nobody owns the follow-up yet.',
      },
      {
        id: '02',
        day: 'Tuesday',
        dateTime: '2026-11-24T11:40:00-05:00',
        time: '11:40 AM',
        source: 'Slack / #pilot',
        shortSource: 'Slack',
        title: 'Avery offers to take the mapping follow-up',
        detail:
          'Avery offers to get the customer’s confirmation by Friday. The task now has a proposed owner and a due date, waiting for review.',
      },
      {
        id: '03',
        day: 'Friday',
        dateTime: '2026-11-27T15:22:00-05:00',
        time: '3:22 PM',
        source: 'Email / Elena, customer',
        shortSource: 'Email',
        title: 'Customer sends a revised mapping',
        detail:
          'Elena sends a revised field mapping and says it should work. That is the customer’s claim; nobody has checked it against a test import yet.',
      },
    ],
    flow: {
      evidenceGroups: [
        {
          id: 'conversations',
          icons: ['Telegram', 'Slack', 'Email'],
          label: 'Conversations',
          detail: 'Telegram groups · Slack channels · forwarded email',
        },
        {
          id: 'knowledge',
          icons: ['Meeting', 'Documents'],
          label: 'Meetings & documents',
          detail: 'Optional call capture · Uploaded reference files',
        },
        {
          id: 'systems',
          icons: ['GitHub', 'Sentry'],
          label: 'Delivery & incidents',
          detail: 'GitHub changes · Sentry issues',
        },
      ],
      workspaceRecords: [
        {
          type: 'Task',
          title: 'Confirm the field mapping',
          detail: 'Proposed owner: Avery · Due Friday',
          state: 'Revised mapping received; not checked yet',
        },
      ],
      workspaceViews: ['Task boards', 'Customer context', 'Calendar', 'Files'],
      agent: {
        surfaces: ['Web', 'Slack', 'Telegram', 'Own agent via MCP'],
        clients: ['Claude', 'Codex', 'Any MCP client'],
        question: 'Where does the pilot stand, and what still needs to happen?',
        answer:
          'It stays on CSV import until the mapping is confirmed [01]. Avery offered to take the follow-up, pending review [02]. The customer sent a revised mapping [03].',
        conflict: 'A revised mapping is not a confirmed one. Check it before switching.',
      },
    },
  },
  connectors: {
    slack: {
      diagram: {
        question: 'What did we decide about the Acme rollout?',
        records: [
          {
            label: '#acme-rollout',
            detail: 'Maya Chen proposes a staged launch',
            time: '09:18',
          },
          {
            label: 'Thread reply',
            detail: 'Priya Shah confirms the 18-team beta cohort',
            time: '10:04',
          },
          {
            label: 'launch-risks.pdf',
            detail: 'Migration risk shared in the thread',
            time: '10:27',
          },
        ],
        answer:
          'The team chose a staged Acme rollout for an 18-team beta cohort, with migration risk reviewed before broad release.',
        citations: ['Slack message', 'Thread reply', 'Shared file'],
      },
      scenario: {
        title: 'A decision stops disappearing into a thread',
        situation:
          'The Acme rollout changes across a channel message, a reply thread, and a shared risk document. Two days later, leadership asks for the final decision.',
        chronology: [
          'Timeline syncs #acme-rollout and keeps the message and reply context together.',
          'The record keeps the shared file’s name and link beside the discussion. Its attachment contents are not imported.',
          'The answer resolves the staged-launch decision in time order and links to the exact Slack records.',
        ],
        result:
          'Leadership can verify the beta-cohort decision without asking the channel to reconstruct it.',
      },
    },
    github: {
      diagram: {
        question: 'What shipped for the Acme rollout?',
        records: [
          { label: 'PR #482', detail: 'New importer approved', time: '14:08' },
          { label: 'CI #1602', detail: 'Integration suite passed', time: '14:31' },
          { label: 'v2.8.0', detail: 'GitHub release published', time: '15:06' },
        ],
        answer:
          'GitHub release v2.8.0 published the Acme importer after review approval and a passing integration workflow.',
        citations: ['PR #482', 'Workflow #1602', 'Release v2.8.0'],
      },
      scenario: {
        title: 'A release note gains its missing middle',
        situation:
          'The Acme importer begins as planned work, changes during review, passes CI, and appears in a GitHub release. The tag alone cannot explain the verification path.',
        chronology: [
          'Timeline records PR #482, its review summary, and its review conversation.',
          'The merge and CI #1602 show when implementation and verification happened.',
          'Release v2.8.0 closes the publication sequence while citations preserve the route back to GitHub.',
        ],
        result:
          'The summary shows the review and verification recorded in GitHub. Deployment status needs separate evidence.',
      },
    },
    linear: {
      diagram: {
        question: 'Why is the Acme rollout still waiting?',
        records: [
          { label: 'ENG-241', detail: 'backfill validation raised to urgent', time: 'Mon' },
          { label: 'Issue comment', detail: 'Test tenant needs one more run', time: 'Tue' },
          { label: 'Project update', detail: 'Friday review remains the target', time: 'Wed' },
        ],
        answer:
          'The Acme rollout is waiting on backfill validation: ENG-241 is urgent, and the test tenant needs another run before Friday’s review.',
        citations: ['ENG-241', 'Issue comment', 'Project update'],
      },
      scenario: {
        title: 'A status change gets a reason',
        situation:
          'The Acme rollout date holds while an urgent backfill issue needs another validation run. The status update needs the cause, not a list of changed fields.',
        chronology: [
          'Timeline records ENG-241 state, priority, assignee, and comment context.',
          'The Acme rollout project update lands in the same chronology as the issue evidence.',
          'A cited answer explains the validation dependency behind the schedule.',
        ],
        result:
          'The update explains why the rollout is waiting while Linear stays authoritative for the plan.',
      },
    },
    googleDrive: {
      diagram: {
        question: 'Who owns the next Acme rollout review?',
        records: [
          {
            label: 'migration-checklist.docx',
            detail: 'Owner changed to Priya Shah',
            time: '11:02',
          },
          {
            label: 'Captured version',
            detail: 'Friday review recorded in Timeline',
            time: '11:04',
          },
          {
            label: 'launch-plan.pdf',
            detail: 'Staged beta cohort added',
            time: '14:15',
          },
        ],
        answer:
          'Priya Shah owns Friday’s Acme migration review, and the latest captured launch plan records the staged beta cohort.',
        citations: ['Migration checklist', 'Captured version', 'Launch plan'],
      },
      scenario: {
        title: 'The answer cites the version that mattered',
        situation:
          'The Acme migration checklist changes owner and review date before a later launch plan records the staged cohort. A handoff must distinguish the states Timeline actually observed.',
        chronology: [
          'Timeline observes the changed migration checklist when Drive reconciliation processes the changes feed.',
          'The supported file snapshot becomes captured evidence beside its cited change event.',
          'A later captured launch plan joins the chronology without erasing the earlier checklist version.',
        ],
        result:
          'The handoff names Priya Shah and Friday’s review while preserving the captured source versions.',
      },
    },
    monday: {
      diagram: {
        question: 'Why is the Acme rollout marked at risk?',
        records: [
          { label: 'Acme launch board', detail: 'Owner changed to Priya Shah', time: '08:42' },
          { label: 'backfill subitem', detail: 'Test-tenant validation blocked', time: '09:17' },
          { label: 'Rollout WorkDoc', detail: 'Staged-cohort fallback added', time: '12:06' },
        ],
        answer:
          'The Acme rollout is at risk because backfill validation blocks activation; Priya Shah owns the Friday review and the WorkDoc records a staged-cohort fallback.',
        citations: ['Launch board', 'backfill subitem', 'Rollout WorkDoc'],
      },
      scenario: {
        title: 'A board row becomes a traceable operating story',
        situation:
          'The Acme launch record changes owner while a nested backfill subitem describes the blocker and a WorkDoc revises the fallback. The status column alone misses the connection.',
        chronology: [
          'Timeline records the launch-board schema and record changes with their human labels.',
          'The backfill subitem and its updates remain connected to the selected parent board.',
          'The rollout WorkDoc joins the evidence sequence and supports the final answer.',
        ],
        result:
          'The team sees the current risk, Priya Shah’s ownership, and the staged fallback in one cited narrative.',
      },
    },
    sentry: {
      diagram: {
        question: 'What broke after the Acme rollout release?',
        records: [
          { label: 'Release v2.8.0', detail: 'Release creation captured', time: '15:06' },
          { label: 'ACME-913', detail: 'Onboarding callback error last seen', time: '15:19' },
          {
            label: 'ACME-913',
            detail: 'Current status observed: resolved',
            time: 'Source time 15:19',
          },
        ],
        answer:
          'ACME-913 appeared after release v2.8.0 and is now resolved; the Sentry lifecycle record does not establish when the resolution action occurred.',
        citations: ['Release v2.8.0', 'ACME-913 occurrence', 'ACME-913 status'],
      },
      scenario: {
        title: 'An alert becomes a complete incident narrative',
        situation:
          'ACME-913 opens after release v2.8.0, the team discusses impact, a pull request rolls back the change, and Sentry later reports the issue as resolved.',
        chronology: [
          'Timeline places the Sentry release and ACME-913 lifecycle evidence beside one another while retaining source occurrence timestamps.',
          'Slack and GitHub evidence can fill in impact, rollback choice, and remediation.',
          'The final answer cites each system without pretending any one record tells the whole story.',
        ],
        result:
          'The incident review starts from a sourced Acme chronology instead of manual timestamp matching.',
      },
    },
  },
  editorial: {
    slackAndDrive: {
      label: 'Acme rollout query',
      query: 'What changed in the Acme rollout plan, and what is still undecided?',
      sources: [
        {
          provider: 'Slack',
          stamp: 'Mon / 09:14',
          signal: 'Maya Chen approves the onboarding copy in #acme-rollout.',
        },
        {
          provider: 'Google Drive',
          stamp: 'Tue / 15:40',
          signal: 'The migration checklist records Friday’s review and Priya Shah as owner.',
        },
        {
          provider: 'Slack',
          stamp: 'Wed / 11:05',
          signal: 'The rollout thread says pricing language is still open.',
        },
      ],
      chronology: ['Copy approved', 'Review assigned', 'Open pricing question'],
      answerTitle: 'The review date and owner are set; pricing is still unresolved.',
      answerBody:
        'The migration review is due Friday with Priya Shah as owner. The latest Acme rollout discussion still leaves pricing language open.',
      citations: ['01', '02', '03'],
    },
    weeklyEngineering: {
      label: 'Acme rollout compilation',
      query: 'What changed in the Acme rollout from Monday through Friday?',
      sources: [
        {
          provider: 'Linear',
          stamp: 'Tue / 10:20',
          signal: 'ENG-241 moves to urgent while backfill validation continues.',
        },
        {
          provider: 'GitHub',
          stamp: 'Wed / 14:35',
          signal: 'PR #482 merges and CI #1602 passes.',
        },
        {
          provider: 'Slack',
          stamp: 'Thu / 16:10',
          signal: 'The broad rollout remains held for Friday’s backfill review.',
        },
      ],
      chronology: ['Blocker escalated', 'Code merged', 'Rollout held'],
      answerTitle: 'Implementation merged; the rollout is still waiting on backfill.',
      answerBody:
        'PR #482 merged with passing checks, but ENG-241 still needs another backfill validation run before Friday’s review. The evidence supports implementation completion, not broad-release readiness.',
      citations: ['01', '02', '03'],
    },
    sentryIncident: {
      label: 'Acme incident reconstruction',
      query: 'What changed before ACME-913 appeared, and what evidence confirms the fix?',
      sources: [
        {
          provider: 'GitHub',
          stamp: '14:05',
          signal: 'Release v2.8.0 containing the new importer is published.',
        },
        {
          provider: 'Sentry',
          stamp: '14:22',
          signal: 'ACME-913 enters an active issue state after the release.',
        },
        {
          provider: 'Slack',
          stamp: '14:47',
          signal: 'Responders reproduce the callback failure and choose a rollback.',
        },
        {
          provider: 'Sentry',
          stamp: '15:31',
          signal: 'ACME-913 is observed as resolved after the rollback window.',
        },
      ],
      chronology: ['Release', 'Detection', 'Rollback decision', 'Resolution'],
      answerTitle: 'The release is correlated; the rollback strengthens the case.',
      answerBody:
        'ACME-913 appeared after v2.8.0 and was observed as resolved after the rollback window. That sequence supports a likely connection, but the final account still needs code-level evidence before calling the release the confirmed cause.',
      citations: ['01', '02', '03', '04'],
    },
  },
} as const;

export function rolloutSourceId(id: (typeof PUBLIC_DEMO_STORY.landing.events)[number]['id']) {
  return `answer-evidence-${id}`;
}
