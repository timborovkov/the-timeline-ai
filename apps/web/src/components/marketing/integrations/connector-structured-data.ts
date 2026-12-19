import {
  CONNECTORS,
  type ConnectorContent,
} from '@/components/marketing/integrations/connector-content';
import { INTEGRATION_DIRECTORY_DOCUMENT } from '@/components/marketing/integrations/connector-public-documents';
import { WORKS_WITH_TOOLS } from '@/components/marketing/integrations/works-with-content';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { canonicalPublicUrl } from '@/lib/public-site/registry';
import { buildPublicStructuredData } from '@/lib/public-site/structured-data';
import { getSiteUrl } from '@/lib/site-url';

export function connectorStructuredData(connector: ConnectorContent, siteUrl = getSiteUrl()) {
  return buildPublicStructuredData(
    PUBLIC_DOCUMENT_REGISTRY.require(`/integrations/${connector.slug}`),
    siteUrl,
  );
}

export function directoryStructuredData(siteUrl = getSiteUrl()) {
  const connectors = [...CONNECTORS, ...WORKS_WITH_TOOLS];
  const canonical = canonicalPublicUrl(siteUrl, INTEGRATION_DIRECTORY_DOCUMENT.canonicalPath);
  const graph = buildPublicStructuredData(INTEGRATION_DIRECTORY_DOCUMENT, siteUrl);

  return {
    ...graph,
    '@graph': [
      ...graph['@graph'],
      {
        '@type': 'ItemList',
        '@id': `${canonical}#connectors`,
        numberOfItems: connectors.length,
        itemListElement: connectors.map((connector, index) => ({
          '@type': 'ListItem',
          position: index + 1,
          name: connector.name,
          url: canonicalPublicUrl(siteUrl, `/integrations/${connector.slug}`),
        })),
      },
    ],
  };
}
