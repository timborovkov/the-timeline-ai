import { ArrowLeft } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';

import layout from './enterprise.module.css';

import styles from '@/components/marketing/editorial/editorial.module.css';
import { EnterpriseEnquiryForm } from '@/components/marketing/enterprise-enquiry-form';
import kit from '@/components/marketing/kit/kit.module.css';
import { PageHero, PublicSection } from '@/components/marketing/kit/page-hero';
import { SupportMailto } from '@/components/support-email-provider';
import {
  ENTERPRISE_RESPONSE_EXPECTATION,
  parseEnterpriseEnquiryPrefill,
  parseEnterpriseTopicPrefill,
} from '@/lib/enterprise-enquiry';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { metadataForPublicDocument } from '@/lib/public-site/metadata';
import { GITHUB_LICENSE_URL, GITHUB_SELF_HOSTING_URL } from '@/lib/support-links';
import { cn } from '@/lib/utils';

export const metadata: Metadata = metadataForPublicDocument(
  PUBLIC_DOCUMENT_REGISTRY.require('/contact/enterprise'),
);

export const dynamic = 'force-dynamic';

export default async function EnterpriseContactPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const prefill = parseEnterpriseEnquiryPrefill(params);
  const defaultTopics = parseEnterpriseTopicPrefill(params);

  return (
    <main id="main" tabIndex={-1}>
      <article>
        <PageHero
          kicker="Enterprise"
          title="Enterprise enquiry"
          lede={
            <>
              Discuss deployment, support, procurement and pricing for your team. For routine
              product support, use{' '}
              <Link href="/help/support" className={styles.inlineLink}>
                Help and support
              </Link>
              .
            </>
          }
          note={ENTERPRISE_RESPONSE_EXPECTATION}
          actions={
            <Link href="/pricing" className={kit.textLink}>
              <ArrowLeft aria-hidden="true" className="size-4" />
              Back to pricing
            </Link>
          }
        />

        <PublicSection rule={false} className={styles.leadFigure}>
          <div className={layout.grid}>
            <aside className={layout.aside}>
              <section
                aria-labelledby="enterprise-deployment-title"
                className={cn(kit.panel, layout.note)}
                data-enterprise-deployment
              >
                <h2 id="enterprise-deployment-title" className={kit.cardTitle}>
                  Deployment options
                </h2>
                <p>
                  The Timeline team can set up and maintain an on-premise or private-cloud
                  deployment for your organisation. Choose “On-premise deployment” below and tell us
                  the environment you need.
                </p>
                <p>
                  Prefer to manage your own deployment? The Timeline is source-available under the{' '}
                  <a
                    href={GITHUB_LICENSE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={styles.inlineLink}
                  >
                    Elastic License 2.0
                  </a>
                  . See the license terms and{' '}
                  <a
                    href={GITHUB_SELF_HOSTING_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={styles.inlineLink}
                  >
                    self-hosting guide
                  </a>
                  .
                </p>
              </section>

              <p className={layout.email}>
                Prefer email? Write to <SupportMailto className={styles.inlineLink} /> with
                “Enterprise” in the subject.
              </p>
            </aside>

            <div className={cn(kit.panel, kit.panelRaised, layout.form)}>
              <EnterpriseEnquiryForm prefill={prefill} defaultTopics={defaultTopics} />
            </div>
          </div>
        </PublicSection>
      </article>
    </main>
  );
}
