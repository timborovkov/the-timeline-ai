import { Video } from 'lucide-react';

import styles from '@/app/(landing)/home.module.css';
import trace from '@/components/marketing/home/cited-answer.module.css';
import { PUBLIC_DEMO_STORY, rolloutSourceId } from '@/components/marketing/public-demo-story';
import { ProviderLogo } from '@/components/provider-logo';

const LOGIN_EVENTS = PUBLIC_DEMO_STORY.landing.events;
type SourceId = (typeof LOGIN_EVENTS)[number]['id'];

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
        </div>
      </article>

      <section className={styles.receiptLedger} aria-labelledby="receipt-ledger-title">
        <header className={styles.ledgerTitle}>
          <span id="receipt-ledger-title">Sources behind this answer</span>
        </header>
        <ol className={trace.sourceList}>
          {LOGIN_EVENTS.map((event) => (
            <li
              key={event.id}
              id={rolloutSourceId(event.id)}
              data-source={event.id}
              tabIndex={-1}
              className={`${trace.evidence} ${trace.sourceRow}`}
            >
              <span className={trace.sourceNumber}>[{event.id}]</span>
              <SourceLogo source={event.shortSource} />
              <div>
                <strong>{event.title}</strong>
                <small>
                  {event.shortSource} · {event.day.slice(0, 3)} {event.time}
                </small>
              </div>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function SourceLogo({ source }: { source: (typeof LOGIN_EVENTS)[number]['shortSource'] }) {
  return (
    <span className={trace.sourceLogo}>
      {source === 'Meeting' ? (
        <Video size={17} aria-hidden="true" />
      ) : (
        <ProviderLogo size="xs" src={`/connectors/${source.toLowerCase()}.svg`} />
      )}
    </span>
  );
}

function Citation({ id, label }: { id: SourceId; label: string }) {
  return (
    <a href={`#${rolloutSourceId(id)}`} className={styles.citation} data-source={id}>
      <span aria-hidden="true">[{id}]</span>
      <span className="sr-only">
        Source {id}: {label}
      </span>
    </a>
  );
}
