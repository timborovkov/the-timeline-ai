import { PUBLIC_PRICING } from '@/lib/public-pricing';
import type { PublicCanonicalPath } from '@/lib/public-site/types';

export const FAQ_HUB = {
  route: '/faq' as const satisfies PublicCanonicalPath,
  seoTitle: 'Common questions about The Timeline',
  seoDescription:
    'What Timeline captures, who can see it, how records stay current and how pricing works.',
  title: 'Common questions.',
  summary: 'How shared work memory helps your team and agents continue internal work.',
} as const;

export const FAQ_GROUPS = [
  {
    heading: 'Getting started',
    href: '/how-it-works' as const satisfies PublicCanonicalPath,
    entries: [
      {
        question: 'What does The Timeline do?',
        answer:
          'Timeline turns selected internal discussions, documents and tool activity into shared work memory: connected projects, tasks, decisions and their source-linked history. People and agents can recover the reasoning, understand progress and continue the work.',
      },
      {
        question: 'Who is it for?',
        answer:
          'Context-heavy small remote teams using AI agents, with work spread across internal discussions, documents, tickets and code. Use the same memory to recover decisions, catch up and hand work between people and agents. Customer preparation is another use.',
      },
      {
        question: 'Why not connect Claude directly to Slack and GitHub?',
        answer:
          'Direct connectors give an agent sources to investigate. Timeline maintains connected records and their history so the next person or agent can reuse the team’s context. Retrieval selects relevant records and evidence for the task. Background summaries can be pending or stale; MCP access does not automatically inject context into every session.',
      },
      {
        question: 'How is this different from a company brain or enterprise search?',
        answer:
          'Search finds what was written and returns the matches. Timeline keeps decisions, owners and open work as records with their history, each linked to its sources. An accepted decision, a change waiting for review and a claim made in a source stay labelled as different things. It is built for work that is still moving: new activity from the sources you selected adds to the record, and changes that need a decision wait for review.',
        more: { href: '/guides/what-is-a-company-brain', label: 'What a company brain is' },
      },
      {
        question: 'What should I add first?',
        answer:
          'Start with one real question. Add a relevant note or document, or connect the source where the work happens. After processing, ask about it and open the supporting source.',
      },
    ],
  },
  {
    heading: 'Capture and access',
    href: '/help/integrations' as const satisfies PublicCanonicalPath,
    entries: [
      {
        question: 'Does connecting an account import everything?',
        answer:
          'No. You select supported sources and activate capture. Initial history varies by connector; some capture future activity only. Check the integration page for its coverage.',
      },
      {
        question: 'Who can see the captured work?',
        answer:
          'Web access follows the workspace’s team, private and restricted visibility rules. Chat destinations have their own scope: an unlinked person in a bound Telegram group can ask against team-visible workspace history. Only bind groups whose participants should receive that context.',
      },
      {
        question: 'Does disconnecting delete what was captured?',
        answer:
          'No. Disconnecting stops the connection; previously captured history remains. Use the data-removal workflow or contact support for deletion requests.',
      },
    ],
  },
  {
    heading: 'Keeping work current',
    href: '/help/work' as const satisfies PublicCanonicalPath,
    entries: [
      {
        question: 'Do I have to approve every change?',
        answer:
          'Eligible routine changes apply under workspace policy and appear in history. Changes that need a decision wait in Approvals, with supporting sources.',
      },
      {
        question: 'How do I connect an AI agent to Slack?',
        answer:
          'For The Timeline, an owner or admin installs the Slack conversation connection, invites the bot and binds a channel to the workspace. Use /ask or @Timeline in that channel to ask about captured work. Native channel-history sync is a separate setup. To let an external agent such as Claude Code read that same work, connect it separately to Timeline through MCP. That gives it permitted Timeline context; it does not install Claude Code in Slack.',
        more: { href: '/help/slack', label: 'Set up Slack and agent access' },
      },
      {
        question: 'Can an agent use the same context?',
        answer:
          'Yes. Connect a supported MCP client to the intended workspace. It can read permitted context and, with capture permission, save progress notes for the next person or agent.',
      },
      {
        question: 'What if an answer is missing something?',
        answer:
          'Check whether the source was captured, finished processing and is visible to you. Missing evidence does not prove something never happened. Add the relevant context or narrow the question.',
      },
    ],
  },
  {
    heading: 'Cost',
    href: '/pricing' as const satisfies PublicCanonicalPath,
    entries: [
      {
        question: 'Can I start free?',
        answer: `Yes. Free supports up to ${PUBLIC_PRICING.freeMembersWord} full members with no card required. Team costs ${PUBLIC_PRICING.teamSeatPrice} per full member per month in USD, excluding applicable taxes.`,
      },
      {
        question: 'What uses the monthly allowance?',
        answer: `AI answers, source analysis, background record maintenance and Timeline’s meeting bot share Included usage. Free includes ${PUBLIC_PRICING.freeIncludedUsage} at internal rates; each paid Team seat contributes ${PUBLIC_PRICING.teamIncludedUsagePerSeat}. These are usage allowances, not cash credits. Pricing and billing help explain the rates.`,
      },
      {
        question: 'What happens when usage runs out?',
        answer:
          'New billable processing pauses while existing records stay accessible. Team owners and admins can enable additional spending with a monthly cap.',
      },
    ],
  },
] as const;

export const FAQ_ENTRIES = FAQ_GROUPS.flatMap((group) => [...group.entries]);
