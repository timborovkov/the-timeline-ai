import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { publicMetadata } from '@/lib/public-metadata';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { socialCardForDocument } from '@/lib/public-social-cards';

const cardFor = (path: '/' | '/pricing' | '/privacy') =>
  socialCardForDocument(PUBLIC_DOCUMENT_REGISTRY.require(path));

describe('publicMetadata', () => {
  it('sets page-specific canonical, OpenGraph, and Twitter metadata', () => {
    const metadata = publicMetadata({
      title: 'Privacy Policy',
      description: 'Privacy details for The Timeline.',
      path: '/privacy',
      socialCard: cardFor('/privacy'),
    });

    expect(metadata).toMatchObject({
      title: 'Privacy Policy',
      description: 'Privacy details for The Timeline.',
      alternates: { canonical: '/privacy' },
      openGraph: {
        title: 'Privacy Policy',
        description: 'Privacy details for The Timeline.',
        url: '/privacy',
        type: 'website',
        siteName: 'The Timeline',
      },
      twitter: {
        card: 'summary_large_image',
        title: 'Privacy Policy',
        description: 'Privacy details for The Timeline.',
        images: [
          { url: '/social/privacy', width: 1200, height: 630, alt: 'Legal: Privacy Policy' },
        ],
      },
    });
  });

  it('preserves page-level robots directives for redirect or noindex pages', () => {
    const metadata = publicMetadata({
      title: 'Contact',
      description: 'Contact The Timeline.',
      path: '/help/support',
      robots: { index: false, follow: true },
    });

    expect(metadata.robots).toEqual({ index: false, follow: true });
    expect(metadata.openGraph).toMatchObject({ title: 'Contact', url: '/help/support' });
  });

  it('uses a unique social image for the homepage', () => {
    const metadata = publicMetadata({
      title: 'Home',
      description: 'A shared work record.',
      path: '/',
      socialCard: cardFor('/'),
    });
    const image = { url: '/social/home' };
    expect(metadata.openGraph).toMatchObject({ images: [image] });
    expect(metadata.twitter).toMatchObject({ images: [image] });
  });

  it('shares the current Free, Team, and Enterprise plans in the pricing image', () => {
    const metadata = publicMetadata({
      title: 'Pricing',
      description: 'Pricing for The Timeline.',
      path: '/pricing',
      socialCard: cardFor('/pricing'),
    });
    const image = { url: '/social/pricing' };

    expect(metadata.openGraph).toMatchObject({ images: [image] });
    expect(metadata.twitter).toMatchObject({ images: [image] });
    expect(cardFor('/pricing')).toMatchObject({
      steps: ['Free, no card required', 'Team seat / month', 'Custom Enterprise'],
      markers: ['$0', '$10', 'QUOTE'],
    });
  });
});
