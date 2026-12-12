import { CompareHubPage } from '@/components/marketing/compare/compare-hub';
import { COMPARE_HUB_ROUTE } from '@/components/marketing/compare/content';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { metadataForPublicDocument } from '@/lib/public-site/metadata';

export const metadata = metadataForPublicDocument(
  PUBLIC_DOCUMENT_REGISTRY.require(COMPARE_HUB_ROUTE),
);

export default function CompareRoutePage() {
  return <CompareHubPage />;
}
