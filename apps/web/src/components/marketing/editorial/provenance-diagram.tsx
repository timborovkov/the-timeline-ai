import styles from '@/components/marketing/editorial/editorial.module.css';
import type { EditorialDiagram } from '@/components/marketing/editorial/guide-types';
import { ProvenanceReveal } from '@/components/marketing/editorial/provenance-reveal';

export function ProvenanceDiagram({
  diagram,
  answerHeadingLevel = 3,
}: {
  diagram: EditorialDiagram;
  answerHeadingLevel?: 2 | 3;
}) {
  return (
    <ProvenanceReveal>
      <figure className={styles.provenanceStage}>
        <figcaption className={styles.provenanceLabel}>{diagram.label}</figcaption>
        <div className={styles.provenanceQuestion}>
          <span>Question</span>
          <p>{diagram.query}</p>
        </div>
        <div className={styles.provenanceGrid}>
          <div className={styles.sourceStack}>
            {diagram.sources.map((source, index) => (
              <div
                key={`${source.provider}-${source.stamp}-${source.signal}`}
                className={styles.sourceCard}
              >
                <div className={styles.sourceMeta}>
                  <span>
                    <span className={styles.citation}>[{String(index + 1).padStart(2, '0')}]</span>{' '}
                    {source.provider}
                  </span>
                  <span>{source.stamp}</span>
                </div>
                <p className={styles.sourceSignal}>{source.signal}</p>
              </div>
            ))}
          </div>
          <div className={styles.chronologyRail} aria-hidden="true">
            {diagram.sources.map((source, index) => (
              <span
                key={`${source.provider}-${source.stamp}-${source.signal}-node`}
                className={styles.railNode}
                style={{ top: `${((index + 0.5) / diagram.sources.length) * 100}%` }}
              />
            ))}
          </div>
          <div className={styles.answerCard}>
            <div className={styles.answerMeta}>
              <span>Cited answer</span>
              <span>{diagram.sources.length} sources</span>
            </div>
            {answerHeadingLevel === 2 ? (
              <h2 className={styles.answerTitle}>{diagram.answerTitle}</h2>
            ) : (
              <h3 className={styles.answerTitle}>{diagram.answerTitle}</h3>
            )}
            <p className={styles.answerBody}>
              {diagram.answerBody}{' '}
              {diagram.citations.map((citation) => (
                <span key={citation} className={styles.citation}>
                  <span className="sr-only">Source citation </span>[{citation}]
                </span>
              ))}
            </p>
            <ol className={styles.chronology}>
              {diagram.chronology.map((event, index) => (
                <li key={event}>
                  <span>{String(index + 1).padStart(2, '0')}</span>
                  <span>{event}</span>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </figure>
    </ProvenanceReveal>
  );
}
