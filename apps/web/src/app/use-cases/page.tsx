import { USE_CASE_HUB } from '@/components/marketing/use-cases/content';
import { UseCaseHubPage } from '@/components/marketing/use-cases/use-case-hub';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { metadataForPublicDocument } from '@/lib/public-site/metadata';

export const metadata = metadataForPublicDocument(
  PUBLIC_DOCUMENT_REGISTRY.require(USE_CASE_HUB.route),
);

export default function UseCasesRoutePage() {
  return <UseCaseHubPage />;
}
