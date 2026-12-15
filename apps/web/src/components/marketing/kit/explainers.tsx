import { Check, FileText, Mail, Scale, Search, Video } from 'lucide-react';
import type { ReactNode } from 'react';

import { Logo } from '@/components/brand/logo';
import styles from '@/components/marketing/kit/kit.module.css';
import { StepLoop } from '@/components/marketing/kit/step-loop';
import { ProviderLogo } from '@/components/provider-logo';

/*
 * The three figures tell the homepage pilot story: a call on Monday keeps the
 * pilot on CSV import, Avery offers the follow-up in Slack on Tuesday, and the
 * customer emails a revised mapping on Friday. Keep them in step with
 * PUBLIC_DEMO_STORY.landing.
 */

type RecordState = 'accepted' | 'pending' | 'claim' | 'open';

const PILOT_RECORD: readonly {
  state: RecordState;
  label: string;
  value: string;
  cite?: string;
}[] = [
  {
    state: 'accepted',
    label: 'Accepted',
    value: 'Stay on CSV import until the mapping is confirmed',
    cite: '01',
  },
  {
    state: 'pending',
    label: 'Pending review',
    value: 'Avery as owner of the follow-up, due Friday',
    cite: '02',
  },
  {
    state: 'claim',
    label: 'From the source',
    value: 'Customer says the revised mapping should work',
    cite: '03',
  },
  { state: 'open', label: 'Still to do', value: 'Check the mapping against a test import' },
];

function PilotRecord({
  stepped = false,
  rows = PILOT_RECORD,
}: {
  stepped?: boolean;
  rows?: typeof PILOT_RECORD;
}) {
  return (
    <div className={styles.record}>
      <div className={styles.recordHead}>
        <span>Pilot import</span>
        <span>Record</span>
      </div>
      <dl className={styles.recordRows}>
        {rows.map((row, index) => (
          <div key={row.label} data-at={stepped ? index + 1 : undefined}>
            <dt>
              <span className={styles.stateDot} data-state={row.state} aria-hidden="true" />
              {row.label}
            </dt>
            <dd>
              {row.value}
              {row.cite ? (
                <span className={styles.cite} aria-label={`Source ${Number(row.cite)}`}>
                  [{row.cite}]
                </span>
              ) : null}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <figure className={styles.figure} aria-label={label}>
      {children}
    </figure>
  );
}

const LOOP_SOURCES = [
  { logo: 'google-meet', time: 'Mon', text: 'Pilot call: stay on CSV for now' },
  { logo: 'slack', time: 'Tue', text: '#pilot: “I’ll take the mapping follow-up”' },
  { logo: 'email', time: 'Fri', text: 'Re: field mapping, revised file attached' },
] as const;

/** What the product does, in three beats: connect, keep the record, ask. */
export function MemoryLoop() {
  return (
    <Figure label="How Timeline works, in three steps">
      <StepLoop steps={3} interval={2600} hold={2600} caption="Illustrative example.">
        <ol className={styles.beats}>
          <li className={styles.beat} data-beat="1">
            <div className={styles.beatStage}>
              <ul className={styles.sourceStack} aria-label="Example activity from connected tools">
                {LOOP_SOURCES.map((source) => (
                  <li key={source.logo}>
                    <ProviderLogo src={`/connectors/${source.logo}.svg`} size="xs" />
                    <time>{source.time}</time>
                    <span>{source.text}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <span className={styles.beatNumber}>1</span>
              <h3 className={styles.beatTitle}>Connect where the work happens</h3>
              <p className={styles.beatBody}>
                Pick the channels, calls and tools behind a project. You choose what is included.
              </p>
            </div>
          </li>
          <li className={styles.beat} data-beat="2">
            <div className={styles.beatStage}>
              <PilotRecord rows={PILOT_RECORD.slice(0, 3)} />
            </div>
            <div>
              <span className={styles.beatNumber}>2</span>
              <h3 className={styles.beatTitle}>Timeline keeps the record</h3>
              <p className={styles.beatBody}>
                As activity arrives it becomes decisions, owners and open work, each linked to the
                message, call or change behind it.
              </p>
            </div>
          </li>
          <li className={styles.beat} data-beat="3">
            <div className={styles.beatStage}>
              <div className={styles.bubble}>
                <p className={styles.bubbleQuestion}>Where does the pilot stand?</p>
                <p className={styles.bubbleAnswer}>
                  Still on CSV import. The revised mapping arrived but nobody has checked it.
                  <span className={styles.cite}>[01]</span>
                  <span className={styles.cite}>[03]</span>
                </p>
                <ul className={styles.chips} aria-label="Places to ask">
                  <li>Web</li>
                  <li>Slack</li>
                  <li>Telegram</li>
                  <li>Your AI agent</li>
                </ul>
              </div>
            </div>
            <div>
              <span className={styles.beatNumber}>3</span>
              <h3 className={styles.beatTitle}>Ask, or let your agent ask</h3>
              <p className={styles.beatBody}>
                People and agents get where things stand, with sources, instead of piecing it
                together again.
              </p>
            </div>
          </li>
        </ol>
      </StepLoop>
    </Figure>
  );
}

export const CONNECTOR_PATHS = {
  connectors: {
    label: 'With direct connectors',
    title: 'The agent investigates the sources.',
    steps: [
      { icon: Video, text: 'Find the call where the import plan changed' },
      { icon: 'slack', text: 'Search Slack for who took the follow-up' },
      { icon: Mail, text: 'Dig the latest email out of the customer thread' },
      { icon: Scale, text: 'Work out which plan holds and what changed since' },
    ],
  },
  timeline: {
    label: 'With Timeline',
    title: 'The agent starts from maintained memory.',
    steps: [
      'Retrieve the pilot record: the decision, its owner and the open check',
      'See what changed since, with accepted and pending changes kept apart',
      'Open a source when something needs checking',
    ],
  },
} as const;

/** The same question answered by investigating sources, and from maintained memory. */
export function ContextRace() {
  const { connectors, timeline } = CONNECTOR_PATHS;
  return (
    <Figure label="One question answered with direct connectors and with Timeline">
      <StepLoop
        steps={5}
        interval={1500}
        hold={3600}
        caption="Illustrative steps for one question. Agents reach Timeline over MCP, alongside the connectors you already use."
      >
        <div className={styles.lanes}>
          <p className={styles.lanePrompt}>
            <span>The question, to your agent</span>
            <strong>“Where does the pilot stand, and what still needs to happen?”</strong>
          </p>
          <section
            className={styles.lane}
            aria-labelledby="race-connectors"
            data-comparison="connectors"
          >
            <span className={styles.laneLabel}>{connectors.label}</span>
            <h3 id="race-connectors" className={styles.laneTitle}>
              {connectors.title}
            </h3>
            <p className={styles.laneBefore}>The work starts when the question is asked.</p>
            <ol className={styles.laneSteps}>
              {connectors.steps.map((step, index) => (
                <li key={step.text} data-at={index + 1}>
                  <span aria-hidden="true">
                    {typeof step.icon === 'string' ? (
                      <ProviderLogo src={`/connectors/${step.icon}.svg`} size="xs" />
                    ) : (
                      <step.icon size={14} />
                    )}
                  </span>
                  {step.text}
                </li>
              ))}
            </ol>
            <p className={styles.laneEnd} data-at={5}>
              <Check aria-hidden="true" size={16} /> Then it starts the task.
            </p>
          </section>
          <section
            className={styles.lane}
            aria-labelledby="race-timeline"
            data-comparison="timeline"
          >
            <span className={styles.laneLabel}>{timeline.label}</span>
            <h3 id="race-timeline" className={styles.laneTitle}>
              {timeline.title}
            </h3>
            <div className={styles.laneBefore}>
              Kept up as the work happened
              <ol aria-label="Sources already captured">
                <li>Mon call</li>
                <li>Tue Slack</li>
                <li>Fri email</li>
              </ol>
            </div>
            <ol className={styles.laneSteps}>
              {timeline.steps.map((step, index) => (
                <li key={step} data-at={index + 1}>
                  <span aria-hidden="true">
                    {index === 2 ? (
                      <FileText size={14} />
                    ) : (
                      <Logo ariaHidden className="size-3.5" />
                    )}
                  </span>
                  {step}
                </li>
              ))}
            </ol>
            <p className={styles.laneEnd} data-at={4}>
              <Check aria-hidden="true" size={16} /> Then it starts the task.
            </p>
          </section>
        </div>
      </StepLoop>
    </Figure>
  );
}

const SEARCH_RESULTS = [
  {
    logo: 'google-drive',
    title: 'Pilot plan (draft)',
    age: '3 weeks ago',
    snippet: 'Move off CSV import once onboarding starts.',
    at: 3,
  },
  {
    logo: 'email',
    title: 'Re: field mapping',
    age: 'Fri',
    snippet: 'Revised mapping attached. This should work now.',
    at: 1,
  },
  {
    logo: 'google-meet',
    title: 'Pilot call transcript',
    age: 'Mon',
    snippet: '…let’s stay on CSV until the mapping is confirmed…',
    at: 4,
  },
  {
    logo: 'slack',
    title: '#pilot',
    age: 'Tue',
    snippet: 'I can take the mapping follow-up, by Friday.',
    at: 2,
  },
] as const;

export const MEMORY_POINTS = [
  {
    title: 'It tracks the state of work',
    body: 'Decisions, owners and open tasks are records with a history, so the answer says what holds now and how it got there.',
  },
  {
    title: 'It knows decided from proposed',
    body: 'An accepted decision, a change waiting for review and a claim someone made in an email stay labelled as different things.',
  },
  {
    title: 'It moves when the work moves',
    body: 'New messages, calls and merges add to the record as they arrive, and changes that need a decision wait for review. Friday’s answer is not Monday’s answer.',
  },
] as const;

/** Search returns matching documents; Timeline returns the record of the work. */
export function MemoryVsSearch() {
  return (
    <Figure label="Search results beside the Timeline record of the same work">
      <StepLoop
        steps={4}
        interval={1700}
        hold={3400}
        caption="Illustrative example of the same work."
      >
        <div className={styles.versus}>
          <section className={styles.versusSide} data-side="search" aria-labelledby="versus-search">
            <div>
              <p className={styles.versusLabel}>Search across everything</p>
              <h3 id="versus-search" className={styles.versusTitle}>
                Finds what was written.
              </h3>
            </div>
            <div>
              <p className={styles.searchBox}>
                <Search aria-hidden="true" size={15} /> pilot import plan
              </p>
              <ul className={styles.results} aria-label="Example search results">
                {SEARCH_RESULTS.map((result) => (
                  <li key={result.title} data-at={result.at}>
                    <ProviderLogo src={`/connectors/${result.logo}.svg`} size="xs" />
                    <strong>{result.title}</strong>
                    <span className={styles.mono}>{result.age}</span>
                    <q>{result.snippet}</q>
                  </li>
                ))}
              </ul>
            </div>
            <p className={styles.versusFoot}>
              Four matches, in no particular order. <strong>Which one still holds?</strong>
            </p>
          </section>
          <span className={styles.versusJoin} aria-hidden="true">
            vs
          </span>
          <section
            className={styles.versusSide}
            data-side="timeline"
            aria-labelledby="versus-timeline"
          >
            <div>
              <p className={styles.versusLabel}>Timeline</p>
              <h3 id="versus-timeline" className={styles.versusTitle}>
                Keeps what was decided.
              </h3>
            </div>
            <div>
              <ol className={styles.rail} aria-label="When each source arrived">
                <li data-at={1}>Mon · call</li>
                <li data-at={2}>Tue · Slack</li>
                <li data-at={3}>Fri · email</li>
              </ol>
              <PilotRecord stepped />
            </div>
            <p className={styles.versusFoot}>
              One record, in order. <strong>Each cited line opens its source.</strong>
            </p>
          </section>
        </div>
      </StepLoop>
    </Figure>
  );
}

export function MemoryPoints() {
  return (
    <ul className={styles.points}>
      {MEMORY_POINTS.map((point) => (
        <li key={point.title}>
          <h3>{point.title}</h3>
          <p>{point.body}</p>
        </li>
      ))}
    </ul>
  );
}
