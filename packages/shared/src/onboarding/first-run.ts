import type { DocumentProcessingStatus } from '@timeline/db/contracts/document-kinds';

export const TEAM_WORK_STYLES = ['email', 'chat', 'dealflow', 'delivery', 'other'] as const;
export type TeamWorkStyle = (typeof TEAM_WORK_STYLES)[number];

export const FIRST_RUN_PHASES = [
  'welcome',
  'choose',
  'processing',
  'record',
  'ask',
  'approve',
  'live',
  'complete',
  'skipped',
  'failed',
] as const;
export type FirstRunPhase = (typeof FIRST_RUN_PHASES)[number];

export const FIRST_RUN_PATHS = [
  'website',
  'document',
  'email',
  'slack',
  'telegram',
  'skip',
] as const;
export const WEBSITE_SUBJECTS = ['own_team', 'other_company'] as const;
export type WebsiteSubject = (typeof WEBSITE_SUBJECTS)[number];

export type FirstRunPath = (typeof FIRST_RUN_PATHS)[number];

/** Marketing/sign-up intent that can lead the first-run chooser. */
export const ONBOARDING_SOURCE_INTENTS = ['slack', 'telegram'] as const;
export type OnboardingSourceIntent = (typeof ONBOARDING_SOURCE_INTENTS)[number];

export const CHOOSER_BASE_SOURCES = ['document', 'email', 'website'] as const;
export type ChooserSourceId = OnboardingSourceIntent | (typeof CHOOSER_BASE_SOURCES)[number];

export function parseOnboardingSourceIntent(value: unknown): OnboardingSourceIntent | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return ONBOARDING_SOURCE_INTENTS.find((intent) => intent === normalized) ?? null;
}

/**
 * Order chooser tabs: preferred connector first (when available), then other
 * live connectors, then Document / Email / Website.
 */
export function orderChooserSources(input: {
  connectors: readonly OnboardingSourceIntent[];
  preferred?: OnboardingSourceIntent | null;
}): ChooserSourceId[] {
  const seen = new Set<OnboardingSourceIntent>();
  const connectors: OnboardingSourceIntent[] = [];
  for (const connector of input.connectors) {
    if (!ONBOARDING_SOURCE_INTENTS.includes(connector) || seen.has(connector)) continue;
    seen.add(connector);
    connectors.push(connector);
  }
  const preferred =
    input.preferred && connectors.includes(input.preferred) ? input.preferred : null;
  const rest = preferred ? connectors.filter((connector) => connector !== preferred) : connectors;
  return preferred
    ? [preferred, ...rest, ...CHOOSER_BASE_SOURCES]
    : [...rest, ...CHOOSER_BASE_SOURCES];
}

/**
 * Source form to open first. Explicit marketing intent wins, then how the team
 * says it works; Document needs no setup, so it covers everything else.
 */
export function initialChooserSource(input: {
  connectors: readonly OnboardingSourceIntent[];
  preferred?: OnboardingSourceIntent | null;
  workStyle?: TeamWorkStyle | null;
  emailAvailable: boolean;
}): ChooserSourceId {
  if (input.preferred && input.connectors.includes(input.preferred)) return input.preferred;
  if (input.workStyle === 'chat') {
    return ONBOARDING_SOURCE_INTENTS.find((id) => input.connectors.includes(id)) ?? 'document';
  }
  if (input.workStyle === 'email' && input.emailAvailable) return 'email';
  return 'document';
}

export function isConnectorStarterPath(
  path: FirstRunPath | null | undefined,
): path is OnboardingSourceIntent {
  return path === 'slack' || path === 'telegram';
}

export type FirstRunScanFailureReason =
  | 'no_readable_text'
  | 'robots'
  | 'unreachable'
  | 'not_enabled'
  | 'rate_limited'
  | 'billing_limited';

export const GO_LIVE_CHANNELS = ['slack', 'telegram', 'email', 'digest', 'meeting'] as const;
export type GoLiveChannel = (typeof GO_LIVE_CHANNELS)[number];

export const GETTING_STARTED_STEPS = ['capture', 'ask', 'approve', 'live'] as const;
export type GettingStartedStep = (typeof GETTING_STARTED_STEPS)[number];

export const WEBSITE_SCAN_PAGE_CAP = 5;
export const ONBOARDING_DOCUMENT_MAX_BYTES = 25 * 1024 * 1024;

export interface WorkStyleOption {
  id: TeamWorkStyle;
  label: string;
  recommendedChannel: Exclude<GoLiveChannel, 'digest' | 'meeting'> | null;
}

export const WORK_STYLE_OPTIONS: readonly WorkStyleOption[] = [
  {
    id: 'email',
    label: 'Lots of client conversations happen over email',
    recommendedChannel: 'email',
  },
  {
    id: 'chat',
    label: "We're chat-first in Slack or Telegram",
    recommendedChannel: 'slack',
  },
  {
    id: 'dealflow',
    label: 'We run a dealflow or investor pipeline',
    recommendedChannel: 'email',
  },
  {
    id: 'delivery',
    label: 'We deliver projects for clients',
    recommendedChannel: 'slack',
  },
  {
    id: 'other',
    label: 'Something else',
    recommendedChannel: null,
  },
];

export const SETUP_SHELL_PHASES: readonly FirstRunPhase[] = [
  'welcome',
  'choose',
  'processing',
  'failed',
];
export const GUIDED_SHELL_PHASES: readonly FirstRunPhase[] = ['record', 'ask', 'approve', 'live'];

export interface FirstRunState {
  teamId: string;
  startedByUserId: string | null;
  phase: FirstRunPhase;
  starterPath: FirstRunPath | null;
  starterSelectedAt: Date | null;
  captureDocumentId: string | null;
  captureEventId: string | null;
  websiteUrl: string | null;
  websiteHost: string | null;
  websiteSubject: WebsiteSubject;
  websiteScanId: string | null;
  scanFailureReason: FirstRunScanFailureReason | null;
  guideHiddenAt: Date | null;
  firstCaptureLandedAt: Date | null;
  workStyle: TeamWorkStyle | null;
  createdAt: Date;
  updatedAt: Date;
}

type ProcessingStepStatus = 'done' | 'active' | 'waiting' | 'failed';

export interface NamedProcessingStep {
  id: string;
  label: string;
  status: ProcessingStepStatus;
  detail?: string;
}

export interface FirstRunSource {
  n: number;
  kind: string;
  title: string;
  meta: string;
  href?: string;
}

export interface FirstRunSuggestion {
  id: string;
  type: string;
  title: string;
  detail: string;
  sourceN: number | null;
  status: 'pending' | 'accepted' | 'rejected' | 'updated';
}

/**
 * Listed website sources own the citation numbers. If the capture event is
 * already one of the crawled pages, keep crawl order so "from N" matches the
 * rows on screen. Only prepend a capture that is not already listed.
 */
export function listedWebsiteSourceEvents<T extends { id: string }>(
  pages: T[],
  extra: T | null,
): T[] {
  if (!extra) return pages;
  if (pages.some((page) => page.id === extra.id)) return pages;
  return [extra, ...pages];
}

export function recommendedGoLiveChannel(
  workStyle: TeamWorkStyle | null | undefined,
): WorkStyleOption['recommendedChannel'] {
  if (!workStyle) return null;
  return WORK_STYLE_OPTIONS.find((option) => option.id === workStyle)?.recommendedChannel ?? null;
}

export function setupProgressLabel(phase: FirstRunPhase): string {
  return phase === 'welcome' ? 'Setup · 1 of 2' : 'Setup · 2 of 2';
}

export function gettingStartedIndex(phase: FirstRunPhase): number {
  if (phase === 'record') return 0;
  if (phase === 'ask') return 1;
  if (phase === 'approve') return 2;
  if (phase === 'live') return 3;
  return -1;
}

export function shouldRedirectToSetup(input: {
  firstRun: FirstRunState | null;
  userId: string;
}): boolean {
  if (!input.firstRun) return false;
  if (input.firstRun.startedByUserId !== input.userId) return false;
  return input.firstRun.phase === 'welcome' || input.firstRun.phase === 'choose';
}

export function canReplaceFirstRunStarter(
  current: { phase: FirstRunPhase; starterPath: FirstRunPath | null } | null | undefined,
  nextPath: FirstRunPath,
): boolean {
  if (!current) return true;
  if (current.starterPath === nextPath) return true;
  return current.phase === 'welcome' || current.phase === 'choose' || current.phase === 'failed';
}

export function firstCaptureJustLanded(
  before: Pick<FirstRunState, 'firstCaptureLandedAt' | 'starterPath'> | null | undefined,
  after: Pick<FirstRunState, 'firstCaptureLandedAt' | 'starterPath'> | null | undefined,
): Exclude<FirstRunPath, 'skip'> | null {
  if (!after?.firstCaptureLandedAt || before?.firstCaptureLandedAt) return null;
  if (
    after.starterPath === 'document' ||
    after.starterPath === 'email' ||
    after.starterPath === 'website' ||
    after.starterPath === 'slack' ||
    after.starterPath === 'telegram'
  ) {
    return after.starterPath;
  }
  return null;
}

export function shouldShowGettingStartedStrip(input: {
  phase: FirstRunPhase | null;
  hidden: boolean;
  pathname: string;
}): boolean {
  if (!input.phase || input.hidden) return false;
  if (!GUIDED_SHELL_PHASES.includes(input.phase)) return false;
  if (input.pathname === '/app') return false;
  return true;
}

function captureChecklistKey(path: FirstRunPath | null): string {
  if (path === 'document') return 'first_document';
  if (path === 'email') return 'email_forwarding';
  if (path === 'slack') return 'slack';
  if (path === 'telegram') return 'telegram';
  return 'first_note';
}

function captureChecklistLabel(path: FirstRunPath | null): string {
  if (path === 'document') return 'Upload a document';
  if (path === 'email') return 'Forward email into the timeline';
  if (path === 'website') return 'Scan your website';
  if (path === 'slack') return 'Connect a Slack channel';
  if (path === 'telegram') return 'Link a Telegram group';
  return 'Capture one timeline event';
}

export function prefilledAskQuestion(input: {
  path: FirstRunPath | null;
  workStyle: TeamWorkStyle | null;
  recordTitle?: string | null;
}): string {
  if (input.path === 'email') {
    return 'What did this thread ask for, and who owns the next step?';
  }
  if (input.path === 'website') {
    return 'What does this site say the company offers, and who is named?';
  }
  if (input.path === 'document') {
    if (input.workStyle === 'dealflow') {
      return 'What is this document asking for, and who are the named counterparts?';
    }
    return 'What is this document about, and who does it name?';
  }
  if (input.path === 'slack') {
    return 'What was decided in this Slack channel, and who owns the next step?';
  }
  if (input.path === 'telegram') {
    return 'What was decided in this Telegram chat, and who owns the next step?';
  }
  return input.recordTitle
    ? `What should I know from ${input.recordTitle}?`
    : 'What should happen next?';
}

/** Before/after line for a first record whose content is ready to ask about. */
export function firstRecordPayoff(path: FirstRunPath | null): string | null {
  switch (path) {
    case 'document':
      return 'Until now, finding an answer meant opening this document and reading through it. Now you can just ask, and see the source.';
    case 'email':
      return 'Until now, finding an answer meant digging through an inbox. Now you can just ask, and see the source.';
    case 'slack':
      return 'Until now, finding an answer meant scrolling back through Slack. Now you can just ask, and see the source.';
    case 'telegram':
      return 'Until now, finding an answer meant scrolling back through Telegram. Now you can just ask, and see the source.';
    case 'website':
      return 'Until now, finding an answer meant clicking through this site. Now you can just ask, and see the source.';
    default:
      return null;
  }
}

export function guidedAskEmptyHint(path: FirstRunPath | null): string {
  if (path === 'email') {
    return 'We filled in a question this thread can answer. Edit it or send it as it is.';
  }
  if (path === 'website') {
    return 'We filled in a question this site can answer. Edit it or send it as it is.';
  }
  if (path === 'document') {
    return 'We filled in a question your upload can answer. Edit it or send it as it is.';
  }
  if (path === 'slack') {
    return 'We filled in a question this Slack channel can answer. Edit it or send it as it is.';
  }
  if (path === 'telegram') {
    return 'We filled in a question this Telegram chat can answer. Edit it or send it as it is.';
  }
  return 'We filled in a question your capture can answer. Edit it or send it as it is.';
}

export const TRY_ASKING_PROMPTS = [
  'Who is mentioned, and in what role?',
  'What should happen next?',
] as const;

export function documentProcessingSteps(
  status: DocumentProcessingStatus | null,
  hasSuggestions: boolean,
  uploadConfirmed = false,
): NamedProcessingStep[] {
  const rank: Record<DocumentProcessingStatus, number> = {
    pending: 1,
    extracting: 2,
    deferred: 2,
    failed: 2,
    chunked: 3,
    embedded: 4,
  };
  const current = status ? rank[status] : 1;
  const extractingFailed = status === 'failed';
  const extractingDetail =
    status === 'deferred'
      ? 'Extraction is waiting to run.'
      : extractingFailed
        ? 'We could not extract text from this file.'
        : 'PDF and Office files up to 25 MB.';
  return [
    {
      id: 'upload',
      label: 'Uploading',
      status: uploadConfirmed || current > 1 ? 'done' : 'active',
    },
    {
      id: 'extract',
      label: 'Extracting text',
      status: extractingFailed
        ? 'failed'
        : current > 2
          ? 'done'
          : current === 2
            ? 'active'
            : 'waiting',
      detail: uploadConfirmed && status === 'pending' ? 'Queued for extraction.' : extractingDetail,
    },
    {
      id: 'index',
      label: 'Indexing it for search and citations',
      status: current > 3 ? 'done' : current === 3 ? 'active' : 'waiting',
    },
    {
      id: 'suggest',
      label: 'Suggesting people, companies and projects',
      status: hasSuggestions ? 'done' : current >= 4 ? 'active' : 'waiting',
    },
  ];
}

export function websiteProcessingSteps(input: {
  host: string | null;
  failureReason: FirstRunScanFailureReason | null;
  pageCount: number;
  hasSuggestions: boolean;
  queued?: boolean;
  fetched?: boolean;
  saved?: boolean;
}): NamedProcessingStep[] {
  if (input.failureReason) {
    const checkDetail =
      input.failureReason === 'unreachable'
        ? 'The site did not respond in time.'
        : input.failureReason === 'robots'
          ? 'The site asked us not to read it.'
          : null;
    const homeDetail =
      input.failureReason === 'no_readable_text'
        ? 'The pages loaded, but they had no readable text.'
        : null;
    return [
      {
        id: 'check',
        label: 'Checking the address',
        status: input.failureReason === 'unreachable' ? 'failed' : 'done',
        ...(checkDetail ? { detail: checkDetail } : {}),
      },
      {
        id: 'home',
        label: 'Reading the home page',
        status: input.failureReason === 'no_readable_text' ? 'failed' : 'waiting',
        ...(homeDetail ? { detail: homeDetail } : {}),
      },
      {
        id: 'pages',
        label: 'Reading about, services and team pages',
        status: 'waiting',
        detail: `Up to ${String(WEBSITE_SCAN_PAGE_CAP)} public pages. Nothing behind a login.`,
      },
      { id: 'save', label: 'Saving each page as cited evidence', status: 'waiting' },
      { id: 'suggest', label: 'Suggesting people, companies and projects', status: 'waiting' },
    ];
  }
  const readingPages = input.pageCount > 1;
  const hasPages = input.pageCount > 0;
  return [
    {
      id: 'check',
      label: 'Checking the address',
      status: hasPages || input.fetched ? 'done' : input.queued ? 'waiting' : 'active',
      ...(input.queued ? { detail: 'Queued for a scan.' } : {}),
    },
    {
      id: 'home',
      label: 'Reading the home page',
      status: hasPages || input.fetched ? 'done' : input.queued ? 'waiting' : 'active',
    },
    {
      id: 'pages',
      label: 'Reading about, services and team pages',
      status: input.fetched ? 'done' : readingPages ? 'active' : 'waiting',
      detail: `Up to ${String(WEBSITE_SCAN_PAGE_CAP)} public pages. Nothing behind a login.`,
    },
    {
      id: 'save',
      label: 'Saving each page as cited evidence',
      status: input.saved ? 'done' : hasPages ? 'active' : 'waiting',
    },
    {
      id: 'suggest',
      label: 'Suggesting people, companies and projects',
      status: input.hasSuggestions ? 'done' : 'waiting',
    },
  ];
}

export function scanFailureCopy(input: {
  host: string | null;
  reason: FirstRunScanFailureReason | null;
}): { title: string; body: string } {
  const host = input.host ?? 'that address';
  if (input.reason === 'robots') {
    return {
      title: `We couldn't read ${host}`,
      body: 'The site asked automated readers not to fetch those pages. Nothing was saved from this attempt.',
    };
  }
  if (input.reason === 'unreachable') {
    return {
      title: `We couldn't reach ${host}`,
      body: 'The website scan did not finish. Any pages already saved remain available; some processing may still be incomplete. You can upload a document or forward an email instead.',
    };
  }
  if (input.reason === 'billing_limited') {
    return {
      title: 'Website scan needs usage allowance',
      body: 'Your team’s usage allowance could not admit this scan. Check Billing or ask a team administrator before trying again.',
    };
  }
  if (input.reason === 'rate_limited') {
    return {
      title: `We couldn't read ${host}`,
      body: 'The website reader is temporarily rate limited. Try again later, upload a document, or forward an email.',
    };
  }
  if (input.reason === 'not_enabled') {
    return {
      title: 'Website scan needs configuration',
      body: 'Contact your administrator to configure website scanning, or upload a document or forward an email.',
    };
  }
  return {
    title: `We couldn't read ${host}`,
    body: 'The pages loaded, but the website reader returned no usable text. Try another public page, upload a document, or forward an email.',
  };
}

function isNonPublicWebsiteHost(host: string): boolean {
  if (!host || host === 'localhost' || host === '::1') return true;
  if (host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (host.includes(':')) {
    if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) return true;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ipv4) return false;
  const a = Number(ipv4[1]);
  const b = Number(ipv4[2]);
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

export function parsePublicWebsiteUrl(
  raw: string,
): { href: string; host: string } | { error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { error: 'Enter a public website address.' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
  } catch {
    return { error: 'Enter a valid public website address.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { error: 'Enter an http or https address.' };
  }
  if (parsed.username || parsed.password)
    return { error: 'Use a public website URL without a username or password.' };
  const host = parsed.hostname.toLowerCase();
  if (isNonPublicWebsiteHost(host)) {
    return { error: 'Enter a public website, not a local address.' };
  }
  parsed.hash = '';
  return { href: parsed.toString(), host };
}

const WORK_STYLE_TYPE_RANK: Record<TeamWorkStyle, readonly string[]> = {
  email: ['person', 'company', 'task', 'deal', 'project'],
  chat: ['person', 'project', 'task', 'company', 'deal'],
  dealflow: ['deal', 'company', 'person', 'task', 'project'],
  delivery: ['project', 'task', 'person', 'company', 'deal'],
  other: ['person', 'company', 'project', 'task', 'deal'],
};

export function suggestionTypeRank(workStyle: TeamWorkStyle | null, type: string): number {
  const order = workStyle ? WORK_STYLE_TYPE_RANK[workStyle] : WORK_STYLE_TYPE_RANK.other;
  const index = order.indexOf(type.toLowerCase());
  return index === -1 ? order.length : index;
}

export function orderChecklistItems<T extends { key: string; label: string }>(
  items: T[],
  path: FirstRunPath | null,
): T[] {
  const captureKey = captureChecklistKey(path);
  const captureLabel = captureChecklistLabel(path);
  const preferred = [captureKey, 'first_ask', 'review_proposal'];
  const rank = (key: string) => {
    const index = preferred.indexOf(key);
    return index === -1 ? preferred.length : index;
  };
  return [...items]
    .map((item) => (item.key === captureKey ? { ...item, label: captureLabel } : item))
    .sort((a, b) => rank(a.key) - rank(b.key));
}
