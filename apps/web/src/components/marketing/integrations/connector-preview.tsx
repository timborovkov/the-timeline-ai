import type { ReactNode } from 'react';

import type { ConnectorContent } from '@/components/marketing/integrations/connector-content';
import styles from '@/components/marketing/integrations/integration-detail.module.css';
import { IntegrationSourceFeed } from '@/components/marketing/integrations/integration-source-feed';
import { ProviderLogo } from '@/components/provider-logo';

/** The figure beside an integration opening: a few source records and what they add up to. */
export function IntegrationPreview({
  title,
  mark,
  records,
  resultTitle,
  result,
  caption,
}: {
  title: string;
  mark: ReactNode;
  records: readonly { time: string; label: string; detail: string }[];
  resultTitle: string;
  result: string;
  caption: string;
}) {
  return (
    <figure className={styles.preview}>
      <div className={styles.previewHeader}>
        <p>{title}</p>
        {mark}
      </div>
      <IntegrationSourceFeed records={records} />
      <div className={styles.result}>
        <p className={styles.resultTitle}>{resultTitle}</p>
        <p>{result}</p>
      </div>
      <figcaption>{caption}</figcaption>
    </figure>
  );
}

export function ConnectorPreview({ connector }: { connector: ConnectorContent }) {
  return (
    <IntegrationPreview
      title={`${connector.name}, in your team’s shared memory`}
      mark={<ProviderLogo src={connector.logo} size="sm" />}
      records={connector.diagram.records}
      resultTitle="The context comes together."
      result={connector.diagram.answer}
      caption="Illustrative example · Sources stay attached to the record."
    />
  );
}
