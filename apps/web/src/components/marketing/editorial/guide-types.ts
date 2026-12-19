import type { MarketingMore } from '@/components/marketing/editorial-more';
import type { MarketingScreenshotSlot } from '@/components/marketing/screenshot-slot';
import type { PublicDocumentDates, PublicSocialCardContent } from '@/lib/public-site/types';

export const NATIVE_EDITORIAL_PROVIDERS = [
  'Granola',
  'GitHub',
  'Linear',
  'Google Drive',
  'Monday.com',
  'Slack',
  'Sentry',
] as const;

export const GUIDE_ROUTES = {
  granolaTeamContext: '/guides/granola-meeting-notes-with-slack-email-and-project-updates',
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
  more?: MarketingMore;
}

interface EditorialWorkflowStep {
  index: string;
  title: string;
  body: string;
  output: string;
  more?: MarketingMore;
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
  more?: MarketingMore;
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
  /** Search <title> when it should keep a query phrase the on-page H1 does not repeat. */
  seoTitle?: string;
  shortTitle: string;
  /** Overrides the shared guide review dates when a guide was last reviewed separately. */
  dates?: PublicDocumentDates;
  /** Featured artwork for the guide's Open Graph card. */
  socialCard?: PublicSocialCardContent;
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
  comparison?: EditorialComparison;
  workflowHeading: string;
  workflowIntro: string;
  workflow: readonly EditorialWorkflowStep[];
  diagram: EditorialDiagram;
  boundaries: readonly EditorialSourceBoundary[];
  limitations: readonly string[];
  faqs: readonly EditorialFaq[];
  relatedRoutes: readonly GuideRoute[];
  screenshots?: readonly MarketingScreenshotSlot[];
  illustration?: {
    kind: 'telegram-group';
    title: string;
    caption: string;
    messages: readonly {
      from: string;
      role: 'member' | 'bot';
      text: string;
    }[];
  };
  /** An explainer figure a guide opts into; shown after its opening context. */
  figure?: {
    kind: 'memory-vs-search';
    heading: string;
    intro: string;
  };
  cta: {
    title: string;
    body: string;
    label: string;
    href: '/sign-up';
  };
  ctaSourceIntent?: 'slack' | 'telegram';
}
