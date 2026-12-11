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
});
