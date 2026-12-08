import { FaqHubPage } from '@/components/marketing/faq/faq-hub';
import { findFaqPublicDocument } from '@/components/marketing/faq/public-documents';
import { metadataForPublicDocument } from '@/lib/public-site';

export const metadata = metadataForPublicDocument(findFaqPublicDocument());

export default function FaqPage() {
  return <FaqHubPage />;
}
