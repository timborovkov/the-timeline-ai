import { ArrowRight } from 'lucide-react';
import Link from 'next/link';

import { EditorialStructuredData } from '@/components/marketing/editorial/editorial-structured-data';
import { MarketingContainer } from '@/components/marketing/marketing-layout';
import { MarketingCtaBand, StartFreeLink } from '@/components/marketing/start-free-cta';
import {
  findUseCase,
  findUseCaseByRoute,
  USE_CASE_HUB,
  USE_CASE_JOB_GROUPS,
  USE_CASE_JOB_OUTCOMES,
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
const record = findUseCaseByRoute(USE_CASE_ROUTES.communicationTrail);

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
              <a href="#choose-your-job" className={styles.textLink}>
                Find your use case
              </a>
            </div>
          </div>
          <UseCasePreview useCase={record} />
        </MarketingContainer>
      </header>

      <MarketingContainer className={styles.directory}>
        <div id="choose-your-job" className={styles.directoryHeading}>
          <h2>{USE_CASE_HUB.directoryHeading}</h2>
          <p>{USE_CASE_HUB.directoryBody}</p>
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
                    <span className={styles.jobName}>{useCase.cardTitle}</span>
                    <h4>{USE_CASE_JOB_OUTCOMES[slug]}</h4>
                    <p>{useCase.cardBody}</p>
                    <ArrowRight aria-hidden="true" className="size-5" />
                  </Link>
                );
              })}
            </div>
          </section>
        ))}
        <p className={styles.sharedRecord}>
          One work record, with source, time and visibility attached.
        </p>
      </MarketingContainer>

      <MarketingCtaBand
        title="Start with the work you want to keep."
        body="Connect a source and ask about the work happening there."
      />
    </main>
  );
}
