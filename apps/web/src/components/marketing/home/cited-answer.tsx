'use client';

import { RotateCcw } from 'lucide-react';
import type { ReactNode } from 'react';

import styles from '@/app/(landing)/home.module.css';
import trace from '@/components/marketing/home/cited-answer.module.css';
import { useRolloutReplay } from '@/components/marketing/home/rollout-replay';
import { PUBLIC_DEMO_STORY } from '@/components/marketing/public-demo-story';

const LOGIN_EVENTS = PUBLIC_DEMO_STORY.landing.events;
type SourceId = (typeof LOGIN_EVENTS)[number]['id'];

function evidenceId(id: SourceId) {
  return `answer-evidence-${id}`;
}

type AnswerState = { readonly since: number; readonly content: ReactNode } | null;

interface AnswerAsOf {
  readonly headline: string;
  readonly body: ReactNode;
  readonly accepted: AnswerState;
  readonly pending: AnswerState;
  readonly fromSource: AnswerState;
  readonly todo: AnswerState;
}

const CSV_STATE = {
  since: 0,
  content: (
    <>
      Stay on CSV import until the mapping is confirmed <SourceRef id="01" />
    </>
  ),
} as const;
const OWNER_STATE = {
  since: 1,
  content: (
    <>
      Avery as owner of the mapping follow-up, due Friday <SourceRef id="02" />
    </>
  ),
} as const;

// One answer per captured event: what someone asking at that moment would get.
const ANSWERS: readonly [AnswerAsOf, AnswerAsOf, AnswerAsOf] = [
  {
    headline: 'The pilot stays on CSV import. Nobody owns the mapping follow-up yet.',
    body: (
      <>
        On Monday’s call, the team agreed to keep the pilot on CSV import until the customer’s field
        mapping is confirmed
        <Citation id="01" label="pilot call" />. Someone still needs to take the follow-up with the
        customer.
      </>
    ),
    accepted: CSV_STATE,
    pending: null,
    fromSource: null,
    todo: { since: 0, content: 'Find an owner to confirm the field mapping with the customer.' },
  },
  {
    headline: 'The pilot is still on CSV import. Avery offered to chase the field mapping.',
    body: (
      <>
        On Monday’s call, the team agreed to keep the pilot on CSV import until the customer’s field
        mapping is confirmed
        <Citation id="01" label="pilot call" />. Avery offered to take the follow-up, due Friday
        <Citation id="02" label="Slack thread" />. The customer hasn’t sent the mapping yet.
      </>
    ),
    accepted: CSV_STATE,
    pending: OWNER_STATE,
    fromSource: null,
    todo: { since: 1, content: 'Get the revised field mapping from the customer by Friday.' },
  },
  {
    headline: 'The pilot is still on CSV import. The field mapping needs checking.',
    body: (
      <>
        On Monday’s call, the team agreed to keep the pilot on CSV import until the customer’s field
        mapping is confirmed
        <Citation id="01" label="pilot call" />. Avery offered to take the follow-up, due Friday
        <Citation id="02" label="Slack thread" />. The customer has since sent a revised mapping,
        but nobody has checked it yet
        <Citation id="03" label="email from the customer" />.
      </>
    ),
    accepted: CSV_STATE,
    pending: OWNER_STATE,
    fromSource: {
      since: 2,
      content: (
        <>
          The customer says the revised mapping should work <SourceRef id="03" />
        </>
      ),
    },
    todo: { since: 2, content: 'Check the mapping against a test import, then plan the switch.' },
  },
];

export function CitedAnswer() {
  const { step, replaying, touched, select, replay } = useRolloutReplay();
  const answer = ANSWERS[step] ?? ANSWERS[2];
  const asOf = LOGIN_EVENTS[step] ?? LOGIN_EVENTS[2];

  return (
    <div className={`${styles.answerLayout} ${trace.example}`} data-home-panel-motion>
      <article
        className={styles.answerWindow}
        // Moving focus into the answer stops the replay, so a step change never
        // removes the citation a keyboard visitor is inspecting.
        onFocus={(event) => {
          if (replaying && !event.target.closest('[data-rollout-replay-button]')) select(step);
        }}
      >
        <div className={styles.answerBar}>
          <span>/ask / Pilot</span>
          <span>
            {step + 1} {step === 0 ? 'source' : 'sources'} linked
          </span>
        </div>
        <div className={styles.question}>
          <span>You</span>
          <p>Where does the pilot stand, and what still needs to happen?</p>
        </div>
        <div className={trace.asOf}>
          <span id="rollout-as-of-label">Ask on</span>
          <div role="group" aria-labelledby="rollout-as-of-label" className={trace.asOfSteps}>
            {LOGIN_EVENTS.map((event, index) => (
              <button
                key={event.id}
                type="button"
                aria-pressed={index === step}
                onClick={() => {
                  select(index);
                }}
              >
                <span>{event.day.slice(0, 3)}</span>{' '}
                <time dateTime={event.dateTime}>{event.time}</time>
              </button>
            ))}
          </div>
          <button
            type="button"
            className={trace.replayButton}
            data-rollout-replay-button
            // aria-disabled keeps keyboard focus on the button while the replay runs.
            onClick={replaying ? undefined : replay}
            aria-disabled={replaying}
          >
            <RotateCcw aria-hidden="true" size={14} />
            {replaying ? 'Replaying' : 'Replay the week'}
          </button>
          <p className="sr-only" aria-live="polite">
            {touched ? `Answer as of ${asOf.day} ${asOf.time}: ${answer.headline}` : ''}
          </p>
        </div>
        <div className={styles.answerBody}>
          <span>Timeline</span>
          <h3 key={`headline-${step}`} className={trace.changed}>
            {answer.headline}
          </h3>
          <p key={`body-${step}`} className={trace.changed}>
            {answer.body}
          </p>
          <dl className={styles.answerStates} aria-label="How each part of the answer is supported">
            <AnswerStateRow term="Accepted" state={answer.accepted} />
            <AnswerStateRow term="Pending review" state={answer.pending} />
            <AnswerStateRow term="From the source" state={answer.fromSource} />
            <AnswerStateRow term="Still to do" state={answer.todo} />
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
          {LOGIN_EVENTS.map((event, index) => (
            <li
              key={event.id}
              id={evidenceId(event.id)}
              data-source={event.id}
              data-rollout-event={index}
              tabIndex={-1}
              className={trace.evidence}
            >
              <div className={styles.sourceCard}>
                <span className={trace.sourceNumber}>[{event.id}]</span>
                <strong>{event.title}</strong>
                <small>
                  {event.shortSource} / {event.day} {event.time}
                  {index > step ? <span className={trace.notYet}>Not captured yet</span> : null}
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

function AnswerStateRow({ term, state }: { term: string; state: AnswerState }) {
  return (
    <div data-empty={state ? undefined : ''}>
      <dt>{term}</dt>
      {state ? (
        <dd key={`${term}-${state.since}`} className={trace.changed}>
          {state.content}
        </dd>
      ) : (
        <dd className={trace.emptyState}>Nothing yet</dd>
      )}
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
