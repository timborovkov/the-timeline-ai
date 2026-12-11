import { ArrowRight } from 'lucide-react';
import Link from 'next/link';

import { EditorialStructuredData } from '@/components/marketing/editorial/editorial-structured-data';
import { MarketingContainer } from '@/components/marketing/marketing-layout';
import { MarketingCtaBand, StartFreeLink } from '@/components/marketing/start-free-cta';
import {
  findUseCaseByRoute,
  USE_CASE_HUB,
  findUseCase,
  USE_CASE_JOB_GROUPS,
  USE_CASE_ROLES,
  USE_CASE_ROUTES,
} from '@/components/marketing/use-cases/content';
import { USE_CASE_PUBLIC_DOCUMENTS } from '@/components/marketing/use-cases/public-documents';
import styles from '@/components/marketing/use-cases/use-case-hub.module.css';
import { UseCasePreview } from '@/components/marketing/use-cases/use-case-preview';
import { buildPublicStructuredData } from '@/lib/public-site';
import { getSiteUrl } from '@/lib/site-url';

function getHubDocument() {
  const document = USE_CASE_PUBLIC_DOCUMENTS.documents.find(
    (candidate) => candidate.canonicalPath === USE_CASE_HUB.route,
  );
  if (!document) throw new Error('The public document registry is missing the use-cases hub');
  return document;
}

const hubDocument = getHubDocument();
const record = findUseCaseByRoute(USE_CASE_ROUTES.founders);

export function UseCaseHubPage() {
  return (
    <main id="main" tabIndex={-1} data-use-cases-hub>
      <EditorialStructuredData data={buildPublicStructuredData(hubDocument, getSiteUrl())} />
      <header>
        <MarketingContainer className={styles.intro}>
          <div>
            <h1 className={styles.title}>{USE_CASE_HUB.title}</h1>
            <p className={styles.summary}>{USE_CASE_HUB.summary}</p>
            <div className={styles.actions}>
              <StartFreeLink className={styles.primary} />
              <a href="#browse-by-role" className={styles.textLink}>
                Find your role
              </a>
            </div>
          </div>
          <UseCasePreview useCase={record} />
        </MarketingContainer>
      </header>

      <MarketingContainer className={styles.directory}>
        <div id="browse-by-role" className={styles.directoryHeading}>
          <h2>{USE_CASE_HUB.directoryHeading}</h2>
          <p>{USE_CASE_HUB.directoryBody}</p>
        </div>
        {USE_CASE_ROLES.map((useCase) => (
          <section key={useCase.route} className={styles.group} aria-label={useCase.cardTitle}>
            <h3>{useCase.cardTitle}</h3>
            <Link href={useCase.route} className={styles.job}>
              <h4>{useCase.title}</h4>
              <p>{useCase.cardBody}</p>
              <ArrowRight aria-hidden="true" className="size-5" />
            </Link>
          </section>
        ))}
        <div
          id="browse-by-feature"
          className={`${styles.directoryHeading} ${styles.featureHeading}`}
        >
          <h2>{USE_CASE_HUB.featureHeading}</h2>
          <p>{USE_CASE_HUB.featureBody}</p>
        </div>
        {USE_CASE_JOB_GROUPS.map((group) => (
          <section key={group.title} className={styles.group} aria-label={group.title}>
            <h3>{group.title}</h3>
            <div className={styles.jobs}>
              {group.slugs.map((slug) => {
                const useCase = findUseCase(slug);
                if (!useCase) throw new Error(`Missing use case: ${slug}`);
                return (
                  <Link key={useCase.route} href={useCase.route} className={styles.job}>
                    <h4>{useCase.cardTitle}</h4>
                    <p>{useCase.cardBody}</p>
                    <ArrowRight aria-hidden="true" className="size-5" />
                  </Link>
                );
              })}
            </div>
          </section>
        ))}
        <p className={styles.sharedRecord}>
          Shared work memory, with source, time and visibility attached.
        </p>
      </MarketingContainer>

      <MarketingCtaBand
        title="Start with the work you want to keep."
        body="Connect one place the work already happens, then ask where it stands."
      />
    </main>
  );
}
