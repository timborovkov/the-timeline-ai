import { FAQ_HUB } from '@/components/marketing/faq/content';
import { FaqHubPage } from '@/components/marketing/faq/faq-hub';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { metadataForPublicDocument } from '@/lib/public-site/metadata';

export const metadata = metadataForPublicDocument(PUBLIC_DOCUMENT_REGISTRY.require(FAQ_HUB.route));

export default function FaqPage() {
  return <FaqHubPage />;
}
