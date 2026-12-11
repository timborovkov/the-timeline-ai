import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { publicMetadata } from '@/lib/public-metadata';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { socialCardForDocument } from '@/lib/public-social-cards';

// The legacy contact URL redirects to support, so its canonical points there.
export const metadata: Metadata = publicMetadata({
  title: 'Contact',
  description: 'Contact The Timeline team for support.',
  path: '/help/support',
  robots: { index: false, follow: true },
  socialCard: socialCardForDocument(PUBLIC_DOCUMENT_REGISTRY.require('/help/support')),
});

export const dynamic = 'force-dynamic';

export default function ContactPage() {
  redirect('/help/support');
}
