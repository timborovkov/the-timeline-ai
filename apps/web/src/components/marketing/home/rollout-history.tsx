import { ArrowDownRight, Video } from 'lucide-react';

import styles from '@/components/marketing/home/rollout-history.module.css';
import { PUBLIC_DEMO_STORY, rolloutSourceId } from '@/components/marketing/public-demo-story';
import { ProviderLogo } from '@/components/provider-logo';

export function RolloutHistory() {
  const events = PUBLIC_DEMO_STORY.landing.events;
  return (
    <figure className={styles.figure} aria-labelledby="rollout-plot-title">
      <figcaption id="rollout-plot-title">The pilot by Friday</figcaption>
      <div className={styles.chart}>
        <div className={styles.dates}>
          {events.map((event) => (
            <time key={event.id} dateTime={event.dateTime}>
              {event.shortSource === 'Meeting' ? (
                <Video size={17} aria-hidden="true" />
              ) : (
                <ProviderLogo
                  size="xs"
                  src={`/connectors/${event.shortSource.toLowerCase()}.svg`}
                />
              )}
              <span aria-hidden="true">{event.day.slice(0, 3)}</span>
              <span className="sr-only">
                {event.day} · {event.shortSource}
              </span>
            </time>
          ))}
        </div>
        <div className={styles.plot}>
          <svg
            className={styles.tracks}
            viewBox="0 0 240 150"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <g className={styles.guides}>
              <path d="M10 0V146 M64 0V146 M226 0V146" />
            </g>
            <g className={styles.decision}>
              <path d="M10 25H235m-7 -5 7 5-7 5" />
              <circle cx="10" cy="25" r="4" />
            </g>
            <g className={styles.validation}>
              <path d="M10 25 C31 25 26 75 54 75 H64" />
              <path className={styles.open} d="M69 75H220" />
              <circle cx="64" cy="75" r="4" />
              <circle cx="226" cy="75" r="5" />
            </g>
            <g className={styles.merge}>
              <path d="M204 111 C204 125 215 125 226 125 H237" />
              <circle cx="204" cy="108" r="3" />
              <circle cx="226" cy="125" r="4" />
            </g>
          </svg>
          <span className={styles.planned}>Follow-up owned</span>
        </div>

        <ul className={styles.states} aria-label="Rollout status and supporting sources">
          <li>
            <a href={`#${rolloutSourceId('01')}`}>
              <span>CSV import</span>
              <strong>
                Still in use <ArrowDownRight aria-hidden="true" />
              </strong>
            </a>
          </li>
          <li>
            <a href={`#${rolloutSourceId('02')}`}>
              <span>Mapping check</span>
              <strong>
                Still open <ArrowDownRight aria-hidden="true" />
              </strong>
            </a>
          </li>
          <li>
            <a href={`#${rolloutSourceId('03')}`}>
              <span>Revised mapping</span>
              <strong>
                Received <ArrowDownRight aria-hidden="true" />
              </strong>
            </a>
          </li>
        </ul>
      </div>
    </figure>
  );
}
