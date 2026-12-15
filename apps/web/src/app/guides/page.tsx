import { ArrowRight } from 'lucide-react';
import Link from 'next/link';

import {
  EDITORIAL_GUIDES,
  GUIDES_ROUTE,
  HOW_IT_WORKS_ROUTE,
} from '@/components/marketing/editorial/content';
import { EditorialBreadcrumb } from '@/components/marketing/editorial/editorial-breadcrumb';
import styles from '@/components/marketing/editorial/editorial.module.css';
import { GuideSourceLogos } from '@/components/marketing/editorial/guide-sources';
import type { EditorialGuide } from '@/components/marketing/editorial/guide-types';
import {
  buildGuidesStructuredData,
  createGuidesMetadata,
} from '@/components/marketing/editorial/metadata';
import {
  ArrowLink,
  kit,
  PublicSection,
  SectionHeading,
} from '@/components/marketing/kit/page-hero';
import { MarketingContainer } from '@/components/marketing/marketing-layout';
import { MarketingCtaBand } from '@/components/marketing/start-free-cta';
import { StructuredDataScript } from '@/components/marketing/structured-data-script';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { cn } from '@/lib/utils';

export const metadata = createGuidesMetadata();

const reviewDateFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

const GUIDE_GROUPS: readonly {
  id: string;
  title: string;
  lede: string;
  slugs: readonly EditorialGuide['slug'][];
}[] = [
  {
    id: 'catch-up',
    title: 'Catch up on work',
    lede: 'Turn busy channels and delivery activity into an update you can check.',
    slugs: [
      'automate-daily-team-updates-in-slack',
      'summarize-slack-channels',
      'telegram-summary-bot-for-work-groups',
      'weekly-engineering-updates-from-slack-linear-and-github',
    ],
  },
  {
    id: 'decisions',
    title: 'Recover decisions and context',
    lede: 'Find what was decided, why, and what changed afterwards.',
    slugs: [
      'decision-log-template',
      'search-slack-and-google-drive-together',
      'telegram-vs-slack-for-work',
      'connect-sentry-incidents-to-releases-discussions-and-fixes',
    ],
  },
  {
    id: 'handover',
    title: 'Follow through and hand over',
    lede: 'Keep commitments and open work attached to the project when people change.',
    slugs: [
      'granola-meeting-notes-with-slack-email-and-project-updates',
      'track-action-items-meetings-slack-email',
      'software-project-handover-checklist-template',
    ],
  },
  {
    id: 'agents',
    title: 'Share context with agents',
    lede: 'Give an agent the same decisions and history your team works from.',
    slugs: ['shared-team-memory-for-claude-code', 'what-is-a-company-brain'],
  },
];

function guidesIn(slugs: readonly string[]) {
  return slugs.flatMap((slug) => EDITORIAL_GUIDES.filter((guide) => guide.slug === slug));
}

export default function GuidesPage() {
  const document = PUBLIC_DOCUMENT_REGISTRY.require(GUIDES_ROUTE);
  return (
    <>
      <StructuredDataScript data={buildGuidesStructuredData()} />
      <main id="main" tabIndex={-1}>
        <header className={kit.hero}>
          <MarketingContainer>
            <EditorialBreadcrumb items={[{ href: '/', label: 'Home' }, { label: 'Guides' }]} />
            <div className={kit.heroGrid}>
              <div>
                <h1 className={kit.heroTitle}>{document.title}</h1>
                <p className={kit.heroLede}>{document.description}</p>
                <p className={kit.heroNote}>
                  Each guide follows one piece of work across the tools it touches, with a worked
                  example and its limits.
                </p>
                <div className={kit.heroActions}>
                  <ArrowLink href={HOW_IT_WORKS_ROUTE}>New here? See how it works</ArrowLink>
                </div>
              </div>
              <nav
                aria-label="Guide topics"
                className={cn(kit.panel, kit.panelRaised, kit.heroVisual, styles.topicPanel)}
              >
                <ul>
                  {GUIDE_GROUPS.map((group) => (
                    <li key={group.id}>
                      <a href={`#${group.id}`} className={styles.topicLink}>
                        <span>
                          <strong>{group.title}</strong>
                          <span>{group.lede}</span>
                        </span>
                        <span className={kit.mono}>
                          {guidesIn(group.slugs).length} guides
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              </nav>
            </div>
          </MarketingContainer>
        </header>

        {GUIDE_GROUPS.map((group, index) => (
          <PublicSection
            key={group.id}
            id={group.id}
            tint={index % 2 === 1}
            aria-labelledby={`${group.id}-title`}
          >
            <SectionHeading id={`${group.id}-title`} title={group.title} lede={group.lede} split />
            <div className={styles.guideCards}>
              {guidesIn(group.slugs).map((guide) => {
                const reviewed = PUBLIC_DOCUMENT_REGISTRY.require(guide.route).dates.reviewed;
                return (
                  <article key={guide.route} className={cn(kit.card, styles.guideCard)}>
                    <GuideSourceLogos sources={guide.nativeConnectors} />
                    <h3 className={kit.cardTitle}>
                      <Link href={guide.route} className={styles.guideCardLink}>
                        {guide.shortTitle}
                      </Link>
                    </h3>
                    <p className={kit.cardBody}>{guide.summary}</p>
                    <p className={styles.guideCardFoot}>
                      <span className={kit.mono}>
                        Reviewed{' '}
                        <time dateTime={reviewed}>
                          {reviewDateFormat.format(new Date(`${reviewed}T00:00:00Z`))}
                        </time>
                      </span>
                      <span className={kit.cardMore} aria-hidden="true">
                        Read the guide <ArrowRight size={15} />
                      </span>
                    </p>
                  </article>
                );
              })}
            </div>
          </PublicSection>
        ))}

        <MarketingCtaBand
          title="Try a guide on your own work."
          body="Connect one source, ask about a real project and open the sources behind the answer."
        />
      </main>
    </>
  );
}
