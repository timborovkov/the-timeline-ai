/**
 * One coherent fictional project for every public acquisition surface.
 * Provider pages use different slices of the same chronology so examples can
 * explain each source without resembling unrelated customer stories.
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
        dateTime: '2026-08-03T08:46:00+03:00',
        time: '08:46',
        source: 'Telegram / Acme launch group',
        shortSource: 'Telegram',
        title: 'Migration handoff requested',
        detail:
          'Maya asks the internal launch group for the current migration plan and the checks the next engineer needs to finish.',
      },
      {
        id: '02',
        day: 'Monday',
        dateTime: '2026-08-03T09:14:00+03:00',
        time: '09:14',
        source: 'Slack / #acme-rollout',
        shortSource: 'Slack',
        title: 'Keep the old importer until validation passes',
        detail:
          'The team agrees in #acme-rollout to keep the old importer until backfill validation passes.',
      },
      {
        id: '03',
        day: 'Tuesday',
        dateTime: '2026-08-04T11:40:00+03:00',
        time: '11:40',
        source: 'Linear / ENG-241',
        shortSource: 'Linear',
        title: 'Backfill validation remains open',
        detail:
          'ENG-241 records the outstanding backfill check and links it to the Acme migration. Validation is not complete.',
      },
      {
        id: '04',
        day: 'Wednesday',
        dateTime: '2026-08-05T15:22:00+03:00',
        time: '15:22',
        source: 'GitHub / PR #482',
        shortSource: 'GitHub',
        title: 'New importer implementation merged',
        detail:
          'PR #482 implements the new importer and references ENG-241. The merge records implementation progress; backfill validation remains separate.',
      },
      {
        id: '05',
        day: 'Thursday',
        dateTime: '2026-08-06T17:08:00+03:00',
        time: '17:08',
        source: 'Timeline Document Drive / migration checklist',
        shortSource: 'Documents',
        title: 'Checklist records the next owner and review',
        detail:
          'The migration checklist names Priya Shah as owner of backfill validation and Friday as the next review.',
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
          detail: 'Launch review · Document Drive baseline',
        },
        {
          id: 'systems',
          icons: ['GitHub', 'Sentry'],
          label: 'Delivery & incidents',
          detail: 'GitHub changes · Sentry issues',
        },
      ],
      timelineEvents: [
        {
          id: '01',
          stamp: 'Mon 08:46',
          dateTime: '2026-08-03T08:46:00+03:00',
          source: 'Telegram',
          title: 'Migration handoff requested',
        },
        {
          id: '02',
          stamp: 'Mon 09:14',
          dateTime: '2026-08-03T09:14:00+03:00',
          source: 'Slack',
          title: 'Keep the old importer',
        },
        {
          id: '03',
          stamp: 'Tue 11:40',
          dateTime: '2026-08-04T11:40:00+03:00',
          source: 'Linear',
          title: 'Validation remains open',
        },
        {
          id: '04',
          stamp: 'Wed 15:22',
          dateTime: '2026-08-05T15:22:00+03:00',
          source: 'GitHub',
          title: 'New importer merged',
        },
        {
          id: '05',
          stamp: 'Thu 17:08',
          dateTime: '2026-08-06T17:08:00+03:00',
          source: 'Document Drive',
          title: 'Priya owns validation',
        },
      ],
      workspaceRecords: [
        {
          type: 'Project',
          title: 'Acme rollout',
          detail: 'At risk · Priya · Review Fri',
          state: 'Status update',
        },
        {
          type: 'Task',
          title: 'Validate backfill',
          detail: 'Blocked · Priya · Due Fri',
          state: 'New task',
        },
        {
          type: 'Person',
          title: 'Priya Shah',
          detail: 'Owns backfill validation',
          state: 'Existing records linked',
        },
        {
          type: 'Decision',
          title: 'Keep the old importer',
          detail: 'Until backfill validation passes',
          state: 'Decision record',
        },
      ],
      workspaceViews: ['Projects', 'Task boards', 'Decisions', 'Calendar', 'Document Drive'],
      agent: {
        surfaces: ['Web', 'Slack', 'Telegram', 'Own agent via MCP'],
        clients: ['Claude', 'Codex', 'Any MCP client'],
        question: 'Why are we keeping the old importer, and what remains open?',
        answer:
          'Keep it until backfill validation passes [02]. The validation task is still open [03].',
        conflict:
          'Implementation merged; validation remains open. Inspect the decision and outstanding check.',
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
          'The shared launch-risk file remains adjacent evidence without implying that Timeline read its attachment body.',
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
          'The release summary reflects review and verification without claiming when or where the change was deployed.',
      },
    },
    linear: {
      diagram: {
        question: 'Why is the Acme rollout still waiting?',
        records: [
          { label: 'ENG-241', detail: 'Backfill validation raised to urgent', time: 'Mon' },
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
        title: 'Connect the incident to the response and follow-up',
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
          signal: 'The team agrees to keep the old importer until backfill validation passes.',
        },
        {
          provider: 'Google Drive',
          stamp: 'Tue / 15:40',
          signal: 'The migration checklist records Friday’s review and Priya Shah as owner.',
        },
        {
          provider: 'Slack',
          stamp: 'Wed / 11:05',
          signal: 'The rollout thread says the backfill validation result is still missing.',
        },
      ],
      chronology: ['Importer decision captured', 'Review assigned', 'Validation still open'],
      answerTitle: 'Priya owns the review; backfill validation remains open.',
      answerBody:
        'The team is keeping the old importer until backfill validation passes. The migration review is due Friday with Priya Shah as owner; the latest discussion still lacks a validation result.',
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
