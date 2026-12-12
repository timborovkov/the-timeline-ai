import { FREE_PLAN_SHORT_CLAIM } from '@/lib/public-pricing';

export const START_FREE_LABEL = 'Start free';
export const START_FREE_HREF = '/sign-up' as const;
export const SEE_IT_FIRST_LABEL = 'Take the tour';
export const SEE_IT_FIRST_HREF = '/product-tour' as const;
export const CTA_MICROCOPY_LEAD = `${FREE_PLAN_SHORT_CLAIM} · no card required ·`;
export const PRODUCT_SCREENSHOT_DIR = '/marketing/screenshots';

export const FIRST_RUN_STEPS = [
  {
    index: '01',
    title: 'Your first team is created',
    detail: 'We create it automatically when you sign up. No card is required.',
  },
  {
    index: '02',
    title: 'Add one project source',
    detail:
      'Start with an existing project document or connect its Slack channel or Telegram group from Sources. Choose a decision you can verify.',
  },
  {
    index: '03',
    title: 'Ask about the work',
    detail:
      'Once activity is available, ask a question from Home or Ask and follow the answer back to its sources.',
  },
] as const;

export const FIRST_RUN_NOTE =
  'A linked Slack channel or Telegram group captures the conversation. Plain-text questions in a direct chat ask the agent; explicit notes and supported media can still be captured.';

// Navigation lists stay explicit: the client navigation would otherwise bundle every page's copy.
// Content tests keep them aligned with the page records.
export const USE_CASE_NAV_ITEMS = [
  { href: '/use-cases/founders', label: 'Founders', group: 'By role' },
  {
    href: '/use-cases/consultancies-and-agencies',
    label: 'Consultancies and agencies',
    group: 'By role',
  },
  { href: '/use-cases/product-and-team-leads', label: 'Product and team leads', group: 'By role' },
  { href: '/use-cases/team-daily-log', label: 'Catching up', group: 'By feature' },
  { href: '/use-cases/communication-trail', label: 'Decisions', group: 'By feature' },
  { href: '/use-cases/task-board', label: 'Follow-ups', group: 'By feature' },
  { href: '/use-cases/onboarding-and-repeat-questions', label: 'Handoffs', group: 'By feature' },
  { href: '/use-cases/customer-context', label: 'Customer context', group: 'By feature' },
] as const;

export const COMPARE_NAV_ITEMS = [
  { href: '/compare/the-timeline-vs-geekbot', label: 'The Timeline vs Geekbot' },
  { href: '/compare/the-timeline-vs-suda', label: 'The Timeline vs Suda' },
  { href: '/compare/the-timeline-vs-memorycrow', label: 'The Timeline vs MemoryCrow' },
  { href: '/compare/the-timeline-vs-achiral', label: 'The Timeline vs Achiral' },
  { href: '/compare/the-timeline-vs-gbrain', label: 'The Timeline vs GBrain' },
  { href: '/compare/the-timeline-vs-granola', label: 'The Timeline vs Granola' },
] as const;

export const INTEGRATION_NAV_ITEMS = [
  {
    href: '/integrations/slack' as const,
    label: 'Slack',
    statusLabel: 'Native sync' as const,
  },
  {
    href: '/integrations/telegram' as const,
    label: 'Telegram',
    statusLabel: 'Capture' as const,
  },
  { href: '/integrations/google-drive' as const, label: 'Google Drive' },
  { href: '/integrations/notion' as const, label: 'Notion' },
  { href: '/integrations/granola' as const, label: 'Granola' },
  { href: '/integrations/github' as const, label: 'GitHub' },
  { href: '/integrations/hubspot' as const, label: 'HubSpot' },
  { href: '/integrations/linear' as const, label: 'Linear' },
  { href: '/integrations/monday' as const, label: 'Monday.com' },
  { href: '/integrations/sentry' as const, label: 'Sentry' },
] as const;

export function publicNavItemLabel(item: { label: string; statusLabel?: string }): string {
  return item.statusLabel ? `${item.label} · ${item.statusLabel}` : item.label;
}

export const TIMELINE_AGENT_SETUP_COMMAND = 'Set up The Timeline - https://thetimeline.cc/llms.txt';

export const AGENT_SETUP_CARD = {
  kicker: 'For agents',
  title: 'Stop making every agent reconstruct the work.',
  body: 'Connect your agent to the decisions, progress and history your team has captured. With capture permission, it can leave an attributed handoff when asked.',
} as const;
