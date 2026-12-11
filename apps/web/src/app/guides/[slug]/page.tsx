import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { EDITORIAL_GUIDES, findEditorialGuide } from '@/components/marketing/editorial/content';
import { EditorialGuidePage } from '@/components/marketing/editorial/guide-page';
import {
  buildGuideStructuredData,
  createGuideMetadata,
} from '@/components/marketing/editorial/metadata';
import { StructuredDataScript } from '@/components/marketing/structured-data-script';

interface GuideRoutePageProps {
  params: Promise<{ slug: string }>;
}

export const dynamicParams = false;

export function generateStaticParams() {
  return EDITORIAL_GUIDES.map((guide) => ({ slug: guide.slug }));
}

export async function generateMetadata({ params }: GuideRoutePageProps): Promise<Metadata> {
  const guide = findEditorialGuide((await params).slug);
  return guide ? createGuideMetadata(guide) : {};
}

export default async function GuideRoutePage({ params }: GuideRoutePageProps) {
  const guide = findEditorialGuide((await params).slug);
  if (!guide) notFound();

  return (
    <>
      <StructuredDataScript data={buildGuideStructuredData(guide)} />
      <EditorialGuidePage guide={guide} />
    </>
  );
}
