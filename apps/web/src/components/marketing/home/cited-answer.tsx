import styles from '@/app/(landing)/home.module.css';
import trace from '@/components/marketing/home/cited-answer.module.css';
import { PUBLIC_DEMO_STORY } from '@/components/marketing/public-demo-story';

const LOGIN_EVENTS = PUBLIC_DEMO_STORY.landing.events;
type SourceId = (typeof LOGIN_EVENTS)[number]['id'];

function evidenceId(id: SourceId) {
  return `answer-evidence-${id}`;
}

export function CitedAnswer() {
  return (
    <div className={`${styles.answerLayout} ${trace.example}`} data-home-panel-motion>
      <article className={styles.answerWindow}>
        <div className={styles.answerBar}>
          <span>/ask / Acme rollout</span>
          <span>{LOGIN_EVENTS.length} sources linked</span>
        </div>
        <div className={styles.question}>
          <span>You</span>
          <p>Why did we delay the release, and what still needs to happen?</p>
        </div>
        <div className={styles.answerBody}>
          <span>Timeline</span>
          <h3>The release waits for backfill validation. That check is still open.</h3>
          <p>
            After a failed backfill check, the team agreed to hold v2.8.0 and keep the old importer
            until validation passes
            <Citation id="01" label="Slack decision" />. Priya said she would run that check on
            Friday
            <Citation id="02" label="rollout review meeting" />. The new importer has since merged,
            but the merge doesn’t complete validation
            <Citation id="03" label="GitHub pull request" />.
          </p>
          <dl className={styles.answerStates} aria-label="How each part of the answer is supported">
            <div>
              <dt>Accepted</dt>
              <dd>
                Hold the release until validation passes <SourceRef id="01" />
              </dd>
            </div>
            <div>
              <dt>Pending review</dt>
              <dd>
                Priya owns validation, planned for Friday <SourceRef id="02" />
              </dd>
            </div>
            <div>
              <dt>From the source</dt>
              <dd>
                PR #482 merged and links the validation work <SourceRef id="03" />
              </dd>
            </div>
            <div>
              <dt>Still to do</dt>
              <dd>Run backfill validation. The release can ship once it passes.</dd>
            </div>
          </dl>
        </div>
        <div className={styles.answerFooter}>
          <span>Each numbered reference matches a source shown here.</span>
        </div>
      </article>

      <section className={styles.receiptLedger} aria-labelledby="receipt-ledger-title">
        <header className={styles.ledgerTitle}>
          <span id="receipt-ledger-title">Sources behind this answer</span>
          <span>{LOGIN_EVENTS.length} sources</span>
        </header>
        <ol>
          {LOGIN_EVENTS.map((event) => (
            <li
              key={event.id}
              id={evidenceId(event.id)}
              data-source={event.id}
              tabIndex={-1}
              className={trace.evidence}
            >
              <div className={styles.sourceCard}>
                <span className={trace.sourceNumber}>[{event.id}]</span>
                <strong>{event.title}</strong>
                <small>
                  {event.shortSource} / {event.day} {event.time}
                </small>
                <p>{event.detail}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function Citation({ id, label }: { id: SourceId; label: string }) {
  return (
    <a href={`#${evidenceId(id)}`} className={styles.citation} data-source={id}>
      <span aria-hidden="true">[{id}]</span>
      <span className="sr-only">
        Source {id}: {label}
      </span>
    </a>
  );
}

function SourceRef({ id }: { id: SourceId }) {
  return <span className={styles.answerStateSource}>[{id}]</span>;
}
