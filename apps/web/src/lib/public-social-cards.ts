import { TEAM_MONTHLY_SEAT_CENTS } from '@timeline/shared/billing/catalog';

import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import type { PublicCanonicalPath, PublicDocument } from '@/lib/public-site/types';

interface FeaturedSocialCard {
  id: string;
  title: string;
  alt: string;
  label: string;
  steps: readonly [string, string, string];
  markers: readonly [string, string, string];
}

export interface PublicSocialCard {
  id: string;
  path: PublicCanonicalPath;
  title: string;
  alt: string;
  label: string;
  steps?: readonly [string, string, string];
  markers?: readonly [string, string, string];
}

const teamSeatPrice = `$${TEAM_MONTHLY_SEAT_CENTS / 100}`;

const FEATURED_SOCIAL_CARDS: Readonly<Record<string, FeaturedSocialCard>> = {
  '/pricing': {
    id: 'pricing',
    title: 'Pricing that starts free',
    alt: `Free without a card, Team at ${teamSeatPrice} per member per month, and custom Enterprise pricing.`,
    label: 'Pricing options',
    steps: ['Free, no card required', 'Team seat / month', 'Custom Enterprise'],
    markers: ['$0', teamSeatPrice, 'QUOTE'],
  },
  '/product-tour': {
    id: 'product-tour',
    title: 'Follow work from source to answer',
    alt: 'The Timeline product tour preview showing how to follow a login issue from its first report to a cited answer.',
    label: 'Product tour',
    steps: ['Login issue reported', 'Linked change merged', 'Check what’s still open'],
    markers: ['08:40', '10:15', '11:04'],
  },
  '/guides/search-slack-and-google-drive-together': {
    id: 'slack-google-drive',
    title: 'Search Slack and Google Drive together',
    alt: 'Guide preview showing Slack threads and Drive documents feeding a cited answer.',
    label: 'Cross-tool search',
    steps: ['Slack threads', 'Drive documents', 'One cited answer'],
    markers: ['CHAT', 'DOC', 'ASK'],
  },
  '/guides/track-action-items-meetings-slack-email': {
    id: 'meeting-action-items',
    title: 'Track action items across conversations',
    alt: 'Guide preview showing how to capture commitments, confirm owners, and track follow-up.',
    label: 'Action items',
    steps: ['Capture commitments', 'Confirm owners', 'Track follow-up'],
    markers: ['LOG', 'OWN', 'DO'],
  },
  '/guides/automate-daily-team-updates-in-slack': {
    id: 'daily-slack-updates',
    title: 'Automate daily team updates in Slack',
    alt: 'Guide preview showing how selected work becomes a daily Slack update with sources.',
    label: 'Daily team updates',
    steps: ['Select the sources', 'Summarize changes', 'Send the update'],
    markers: ['IN', 'LOG', 'OUT'],
  },
};

function socialCardIdFromPath(path: PublicCanonicalPath): string {
  const featured = FEATURED_SOCIAL_CARDS[path];
  if (featured) return featured.id;
  if (path === '/') return 'home';
  return path.slice(1).replaceAll('/', '-');
}

function sectionLabelFor(document: PublicDocument): string {
  const path = document.canonicalPath;
  if (path === '/') return 'Home';
  if (path === '/how-it-works') return 'How it works';
  if (path === '/guides') return 'Guides';
  if (path.startsWith('/guides/')) return 'Guide';
  if (path === '/compare' || path.startsWith('/compare/')) return 'Compare';
  if (path === '/use-cases' || path.startsWith('/use-cases/')) return 'Use cases';
  if (path === '/solutions' || path.startsWith('/solutions/')) return 'Solutions';
  if (path === '/integrations' || path.startsWith('/integrations/')) return 'Integrations';
  if (path === '/help' || path.startsWith('/help/')) return 'Help';
  if (path === '/pricing') return 'Pricing';
  if (path === '/product-tour') return 'Product tour';
  if (path === '/features') return 'Features';
  if (path === '/agents' || path.startsWith('/agents/')) return 'Agents';
  if (path === '/faq') return 'Questions';
  if (path === '/trust') return 'Trust';
  if (path.startsWith('/contact')) return 'Contact';
  if (document.kind === 'legal') return 'Legal';
  if (document.kind === 'support') return 'Support';
  return 'The Timeline';
}

function isSocialCardDocument(document: PublicDocument): boolean {
  return document.kind !== 'machine';
}

function cardFromDocument(document: PublicDocument): PublicSocialCard {
  const featured = FEATURED_SOCIAL_CARDS[document.canonicalPath];
  if (featured) {
    return {
      path: document.canonicalPath,
      ...featured,
    };
  }
  const label = sectionLabelFor(document);
  return {
    id: socialCardIdFromPath(document.canonicalPath),
    path: document.canonicalPath,
    title: document.title,
    alt: `${label}: ${document.title}`,
    label,
  };
}

export const PUBLIC_SOCIAL_CARDS: readonly PublicSocialCard[] = PUBLIC_DOCUMENT_REGISTRY.all()
  .filter(isSocialCardDocument)
  .map(cardFromDocument);

const SOCIAL_CARDS_BY_PATH = new Map(PUBLIC_SOCIAL_CARDS.map((card) => [card.path, card]));
const SOCIAL_CARDS_BY_ID = new Map(PUBLIC_SOCIAL_CARDS.map((card) => [card.id, card]));

export function findPublicSocialCardByPath(path: string): PublicSocialCard | undefined {
  return SOCIAL_CARDS_BY_PATH.get(path as PublicCanonicalPath);
}

export function findPublicSocialCardById(id: string): PublicSocialCard | undefined {
  return SOCIAL_CARDS_BY_ID.get(id);
}

export function socialCardTitleFontSize(title: string): number {
  if (title.length > 72) return 42;
  if (title.length > 54) return 50;
  if (title.length > 38) return 60;
  return 73;
}
