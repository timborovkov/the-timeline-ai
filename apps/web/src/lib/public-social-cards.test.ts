import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import type { PublicCanonicalPath } from '@/lib/public-site/types';
import { publicSocialCards, socialCardForDocument } from '@/lib/public-social-cards';

const PUBLIC_SOCIAL_CARDS = publicSocialCards(PUBLIC_DOCUMENT_REGISTRY);

function findPublicSocialCardByPath(path: PublicCanonicalPath) {
  return socialCardForDocument(PUBLIC_DOCUMENT_REGISTRY.require(path));
}

describe('public social cards', () => {
  it('gives every public HTML page a unique Open Graph card', () => {
    const htmlDocuments = PUBLIC_DOCUMENT_REGISTRY.all().filter(
      (document) => document.kind !== 'machine',
    );

    expect(PUBLIC_SOCIAL_CARDS.length).toBe(htmlDocuments.length);
    expect(new Set(PUBLIC_SOCIAL_CARDS.map((card) => card.id)).size).toBe(
      PUBLIC_SOCIAL_CARDS.length,
    );
    expect(new Set(PUBLIC_SOCIAL_CARDS.map((card) => card.path)).size).toBe(
      PUBLIC_SOCIAL_CARDS.length,
    );

    for (const document of htmlDocuments) {
      const card = findPublicSocialCardByPath(document.canonicalPath);
      expect(card).toBeDefined();
      expect(card?.title.length).toBeGreaterThan(0);
      expect(card?.label.length).toBeGreaterThan(0);
    }
  });

  it('keeps existing featured card URLs and step artwork', () => {
    expect(findPublicSocialCardByPath('/pricing')).toMatchObject({
      id: 'pricing',
      steps: ['Free, no card required', 'Team seat / month', 'Custom Enterprise'],
    });
    expect(findPublicSocialCardByPath('/')).toMatchObject({
      id: 'home',
      label: 'Home',
    });
    expect(findPublicSocialCardByPath('/guides/telegram-vs-slack-for-work')).toMatchObject({
      id: 'guides-telegram-vs-slack-for-work',
      label: 'Guide',
    });
    expect(findPublicSocialCardByPath('/guides/decision-log-template')?.title).toBe(
      'Why keep a decision log, and how to keep it current',
    );
    expect(findPublicSocialCardByPath('/compare/the-timeline-vs-gbrain')).toMatchObject({
      id: 'compare-the-timeline-vs-gbrain',
      label: 'Compare',
      title: 'The Timeline vs GBrain',
    });
    expect(findPublicSocialCardByPath('/compare/the-timeline-vs-granola')).toMatchObject({
      id: 'compare-the-timeline-vs-granola',
      label: 'Compare',
      title: 'The Timeline vs Granola',
    });
  });
});
