import type {
  PublicCanonicalPath,
  PublicDocument,
  PublicDocumentRegistry,
} from '@/lib/public-site/types';

export interface PublicSocialCard {
  id: string;
  path: PublicCanonicalPath;
  title: string;
  alt: string;
  label: string;
  steps?: readonly [string, string, string];
  markers?: readonly [string, string, string];
}

function socialCardIdFromPath(path: PublicCanonicalPath): string {
  if (path === '/') return 'home';
  return path.slice(1).replaceAll('/', '-');
}

export function socialCardForDocument(document: PublicDocument): PublicSocialCard | null {
  const card = document.socialCard;
  if (!card) return null;
  const title = card.title ?? document.title;
  return {
    id: card.id ?? socialCardIdFromPath(document.canonicalPath),
    path: document.canonicalPath,
    title,
    alt: card.alt ?? `${card.label}: ${title}`,
    label: card.label,
    ...(card.steps ? { steps: card.steps } : {}),
    ...(card.markers ? { markers: card.markers } : {}),
  };
}

export function publicSocialCards(registry: PublicDocumentRegistry): readonly PublicSocialCard[] {
  return registry.all().flatMap((document) => socialCardForDocument(document) ?? []);
}

export function socialCardTitleFontSize(title: string): number {
  if (title.length > 72) return 42;
  if (title.length > 54) return 50;
  if (title.length > 38) return 60;
  return 73;
}
