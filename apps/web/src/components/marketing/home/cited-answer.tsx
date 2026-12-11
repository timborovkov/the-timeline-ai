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
          <span>/ask / Pilot</span>
          <span>{LOGIN_EVENTS.length} sources linked</span>
        </div>
        <div className={styles.question}>
          <span>You</span>
          <p>Where does the pilot stand, and what still needs to happen?</p>
        </div>
        <div className={styles.answerBody}>
          <span>Timeline</span>
          <h3>The pilot is still on CSV import. The field mapping needs checking.</h3>
          <p>
            On Monday’s call, the team agreed to keep the pilot on CSV import until the customer’s
            field mapping is confirmed
            <Citation id="01" label="pilot call" />. Avery offered to take the follow-up, due Friday
            <Citation id="02" label="Slack thread" />. The customer has since sent a revised
            mapping, but nobody has checked it yet
            <Citation id="03" label="email from the customer" />.
          </p>
          <dl className={styles.answerStates} aria-label="How each part of the answer is supported">
            <div>
              <dt>Accepted</dt>
              <dd>
                Stay on CSV import until the mapping is confirmed <SourceRef id="01" />
              </dd>
            </div>
            <div>
              <dt>Pending review</dt>
              <dd>
                Avery as owner of the mapping follow-up, due Friday <SourceRef id="02" />
              </dd>
            </div>
            <div>
              <dt>From the source</dt>
              <dd>
                The customer says the revised mapping should work <SourceRef id="03" />
              </dd>
            </div>
            <div>
              <dt>Still to do</dt>
              <dd>Check the mapping against a test import, then plan the switch.</dd>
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
