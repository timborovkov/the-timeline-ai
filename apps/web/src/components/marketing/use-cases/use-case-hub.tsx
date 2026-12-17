import { ArrowRight, Link2 } from 'lucide-react';
import Link from 'next/link';

import kit from '@/components/marketing/kit/kit.module.css';
import { PageHero, PublicSection, SectionHeading } from '@/components/marketing/kit/page-hero';
import { MarketingCtaBand, StartFreeLink } from '@/components/marketing/start-free-cta';
import { StructuredDataScript } from '@/components/marketing/structured-data-script';
import {
  findUseCaseByRoute,
  USE_CASE_HUB,
  findUseCase,
  USE_CASE_JOB_GROUPS,
  USE_CASE_ROLES,
  USE_CASE_ROUTES,
} from '@/components/marketing/use-cases/content';
import styles from '@/components/marketing/use-cases/use-case-hub.module.css';
import { USE_CASE_ICONS } from '@/components/marketing/use-cases/use-case-icons';
import { UseCasePreview } from '@/components/marketing/use-cases/use-case-preview';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { buildPublicStructuredData } from '@/lib/public-site/structured-data';
import { getSiteUrl } from '@/lib/site-url';
import { cn } from '@/lib/utils';

const hubDocument = PUBLIC_DOCUMENT_REGISTRY.require(USE_CASE_HUB.route);
const record = findUseCaseByRoute(USE_CASE_ROUTES.founders);

export function UseCaseHubPage() {
  return (
    <main id="main" tabIndex={-1} data-use-cases-hub>
      <StructuredDataScript data={buildPublicStructuredData(hubDocument, getSiteUrl())} />
      <PageHero
        kicker="Use cases"
        title={USE_CASE_HUB.title}
        lede={USE_CASE_HUB.summary}
        actions={
          <>
            <StartFreeLink className={kit.button} />
            <a href="#browse-by-role" className={kit.textLink}>
              Find your role
            </a>
          </>
        }
        visual={<UseCasePreview useCase={record} />}
      />

      <PublicSection id="browse-by-role" aria-labelledby="browse-by-role-title">
        <SectionHeading
          id="browse-by-role-title"
          title={USE_CASE_HUB.directoryHeading}
          lede={USE_CASE_HUB.directoryBody}
          split
        />
        <ul className={cn(kit.cards, styles.roles)}>
          {USE_CASE_ROLES.map((useCase) => {
            const Icon = USE_CASE_ICONS[useCase.slug];
            return (
              <li key={useCase.route}>
                <Link href={useCase.route} className={cn(kit.card, styles.role)}>
                  <span className={kit.cardIcon} aria-hidden="true">
                    <Icon size={18} />
                  </span>
                  <span className={styles.roleLabel}>{useCase.cardTitle}</span>
                  <h3 className={styles.roleQuestion}>{useCase.title}</h3>
                  <p className={kit.cardBody}>{useCase.cardBody}</p>
                  <span className={cn(kit.cardMore, styles.more)}>
                    See this role <ArrowRight aria-hidden="true" size={16} />
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </PublicSection>

      <PublicSection id="browse-by-feature" aria-labelledby="browse-by-feature-title" tint>
        <SectionHeading
          id="browse-by-feature-title"
          title={USE_CASE_HUB.featureHeading}
          lede={USE_CASE_HUB.featureBody}
          split
        />
        <div className={styles.groups}>
          {USE_CASE_JOB_GROUPS.map((group, index) => (
            <section key={group.title} className={styles.group} aria-label={group.title}>
              <h3 className={styles.groupTitle}>
                <span className={kit.mono} aria-hidden="true">
                  {String(index + 1).padStart(2, '0')}
                </span>
                {group.title}
              </h3>
              <ul className={styles.jobs}>
                {group.slugs.map((slug) => {
                  const useCase = findUseCase(slug);
                  if (!useCase) throw new Error(`Missing use case: ${slug}`);
                  const Icon = USE_CASE_ICONS[useCase.slug];
                  return (
                    <li key={useCase.route}>
                      <Link href={useCase.route} className={cn(kit.card, styles.job)}>
                        <span className={kit.cardIcon} aria-hidden="true">
                          <Icon size={18} />
                        </span>
                        <h4 className={kit.cardTitle}>{useCase.cardTitle}</h4>
                        <p className={kit.cardBody}>{useCase.cardBody}</p>
                        <span className={cn(kit.cardMore, styles.more)}>
                          Read the use case <ArrowRight aria-hidden="true" size={16} />
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
        <p className={styles.sharedRecord}>
          <Link2 aria-hidden="true" size={16} />
          Shared work memory, with source, time and visibility attached.
        </p>
      </PublicSection>

      <MarketingCtaBand
        title="Start with the work you want to keep."
        body="Connect one place the work already happens, then ask where it stands."
      />
    </main>
  );
}
