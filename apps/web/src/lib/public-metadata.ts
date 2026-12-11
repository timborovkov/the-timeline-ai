import type { Metadata } from 'next';

import { PRODUCT_POSITIONING } from '@/lib/product-positioning';
import type { PublicSocialCard } from '@/lib/public-social-cards';

const SITE_NAME = 'The Timeline';
const DEFAULT_IMAGE = {
  url: '/opengraph-image',
  width: 1200,
  height: 630,
  alt: PRODUCT_POSITIONING.socialAlt,
};
const PUBLIC_PREVIEW_ROBOTS = {
  googleBot: {
    'max-video-preview': -1,
    'max-image-preview': 'large',
    'max-snippet': -1,
  },
} satisfies Metadata['robots'];

interface PublicMetadataInput {
  title: string;
  description: string;
  path: string;
  markdownAlternate?: string;
  robots?: Metadata['robots'];
  socialCard?: Pick<PublicSocialCard, 'id' | 'alt'> | null;
}

export function publicMetadata({
  title,
  description,
  path,
  markdownAlternate,
  robots,
  socialCard,
}: PublicMetadataInput): Metadata {
  const image = socialCard
    ? { ...DEFAULT_IMAGE, url: `/social/${socialCard.id}`, alt: socialCard.alt }
    : DEFAULT_IMAGE;
  return {
    title,
    description,
    alternates: {
      canonical: path,
      ...(markdownAlternate ? { types: { 'text/markdown': markdownAlternate } } : {}),
    },
    openGraph: {
      title,
      description,
      type: 'website',
      siteName: SITE_NAME,
      url: path,
      images: [image],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: socialCard ? [image] : ['/twitter-image'],
    },
    robots: robots ?? PUBLIC_PREVIEW_ROBOTS,
  };
}
