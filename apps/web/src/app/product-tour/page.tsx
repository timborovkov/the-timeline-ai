import { PRODUCT_TOUR } from '@/components/marketing/product-tour/content';
import { ProductTourPage } from '@/components/marketing/product-tour/product-tour-page';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { metadataForPublicDocument } from '@/lib/public-site/metadata';

export const metadata = metadataForPublicDocument(
  PUBLIC_DOCUMENT_REGISTRY.require(PRODUCT_TOUR.route),
);

export default function ProductTourRoutePage() {
  return <ProductTourPage />;
}
