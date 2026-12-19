import {
  ArrowLeft,
  Bug,
  ExternalLink,
  GitPullRequest,
  Mail,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense, type ReactNode } from 'react';

import styles from '@/components/help/help.module.css';
import { SupportForm } from '@/components/help/support-form';
import { SupportRequestForm } from '@/components/help/support-request-form';
import kit from '@/components/marketing/kit/kit.module.css';
import { SupportMailto } from '@/components/support-email-provider';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { metadataForPublicDocument } from '@/lib/public-site/metadata';
import {
  GITHUB_BUG_REPORT_URL,
  GITHUB_CONTRIBUTING_URL,
  GITHUB_SECURITY_URL,
} from '@/lib/support-links';
import { cn } from '@/lib/utils';

export const metadata: Metadata = metadataForPublicDocument(
  PUBLIC_DOCUMENT_REGISTRY.require('/help/support'),
);

export default function SupportPage() {
  const form = <SupportForm />;

  return (
    <article className={styles.article}>
      <header className={styles.articleHeader}>
        <Link href="/help" className={styles.backLink}>
          <ArrowLeft aria-hidden="true" className="size-4" />
          All guides
        </Link>
        <p className={cn(kit.kicker, styles.kickerRow)}>Support</p>
        <h1 className={cn(kit.heroTitle, styles.title)}>Choose the right support channel.</h1>
        <p className={styles.articleLede}>
          Keep account details and sensitive reports private. Use GitHub for reproducible,
          non-sensitive bugs and proposed contributions.
        </p>
      </header>

      <section aria-label="Support channels" className={styles.channels}>
        <SupportChannel
          icon={Mail}
          title="Private support"
          body="Send account-specific questions, sensitive bugs, sales requests, or billing questions privately."
          action={<SupportMailto className={styles.footLink} prefix="Email " />}
        />
        <SupportChannel
          icon={Bug}
          title="Report a bug"
          body="Open a public issue only when you can reproduce the problem without customer data, personal data, or secrets."
          href={GITHUB_BUG_REPORT_URL}
          label="Open the bug report form"
          external
        />
        <SupportChannel
          icon={ShieldCheck}
          title="Report a vulnerability"
          body="Follow the private security-reporting process. Never disclose an unpatched vulnerability in a public issue."
          href={GITHUB_SECURITY_URL}
          label="Read the security policy"
          external
        />
        <SupportChannel
          icon={GitPullRequest}
          title="Contribute"
          body="Start with an issue and wait for maintainer agreement before substantial work or a pull request."
          href={GITHUB_CONTRIBUTING_URL}
          label="Read the contribution guide"
          external
        />
      </section>

      <section
        aria-labelledby="private-support-title"
        className={cn(kit.panel, kit.panelRaised, styles.formPanel)}
      >
        <div className={styles.formIntro}>
          <h2 id="private-support-title" className={styles.sectionTitle}>
            Send a private request
          </h2>
          <p className={kit.cardBody}>
            Requests are stored for support handling and emailed to the Timeline team. You can also
            email{' '}
            <SupportMailto className="rounded-sm text-fg underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2" />
            .
          </p>
        </div>
        <Suspense fallback={form}>
          <SupportRequestForm />
        </Suspense>
      </section>
    </article>
  );
}

function SupportChannel({
  icon: Icon,
  title,
  body,
  href,
  label,
  action,
  external = false,
}: {
  icon: LucideIcon;
  title: string;
  body: string;
  href?: string;
  label?: string;
  action?: ReactNode;
  external?: boolean;
}) {
  return (
    <div className={cn(kit.panel, styles.channel)}>
      <span className={kit.cardIcon}>
        <Icon aria-hidden="true" className="size-[1.125rem]" />
      </span>
      <h2 className={kit.cardTitle}>{title}</h2>
      <p className={kit.cardBody}>{body}</p>
      {action ?? (
        <a
          href={href}
          target={external ? '_blank' : undefined}
          rel={external ? 'noreferrer' : undefined}
          className={styles.footLink}
        >
          {label}
          {external ? <ExternalLink aria-hidden="true" className="size-3.5" /> : null}
        </a>
      )}
    </div>
  );
}
