import {
  FREE_ALLOWANCES,
  TEAM_MONTHLY_SEAT_CENTS,
  FREE_MONTHLY_USAGE_CENTS,
  TEAM_MONTHLY_USAGE_PER_SEAT_CENTS,
} from '@timeline/shared/billing/catalog';
import { Check } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';

import styles from '@/components/marketing/pricing-page.module.css';
import { PublicSessionBranch } from '@/components/public-session-branch';

function Included({ children }: { children: ReactNode }) {
  return (
    <li>
      <Check aria-hidden="true" size={16} />
      <span>{children}</span>
    </li>
  );
}

export function PricingPlanGrid() {
  return (
    <div className={styles.planGrid}>
      <article data-pricing-plan="free" className={styles.plan}>
        <h3>Free</h3>
        <p className={styles.price}>$0</p>
        <p className={styles.priceNote}>No card required.</p>
        <ul>
          <Included>Up to {FREE_ALLOWANCES.activeMembers} members</Included>
          <Included>
            ${FREE_MONTHLY_USAGE_CENTS / 100} in monthly Included usage per workspace
          </Included>
          <Included>Community support</Included>
        </ul>
        <PublicSessionBranch
          signedOut={
            <Link
              data-public-analytics-cta="choose_free"
              href="/sign-up"
              className={styles.planAction}
            >
              Start free
            </Link>
          }
          signedIn={
            <Link href="/app/team?section=billing" className={styles.planAction}>
              Open billing
            </Link>
          }
        />
      </article>
      <article data-pricing-plan="team" className={styles.plan}>
        <h3>Team</h3>
        <p className={styles.price}>
          ${TEAM_MONTHLY_SEAT_CENTS / 100}
          <span> per member / month</span>
        </p>
        <p className={styles.priceNote}>Starts with one member.</p>
        <ul>
          <Included>
            ${TEAM_MONTHLY_USAGE_PER_SEAT_CENTS / 100} in monthly Included usage per paid member
          </Included>
          <Included>Optional extra usage with a monthly cap</Included>
          <Included>Priority email support</Included>
        </ul>
        <PublicSessionBranch
          signedOut={
            <Link
              data-public-analytics-cta="choose_team"
              href="/sign-up?plan=team"
              className={styles.planAction}
            >
              Choose Team
            </Link>
          }
          signedIn={
            <Link
              href="/app/team?section=billing&plan=team#change-plan"
              className={styles.planAction}
            >
              Manage plan
            </Link>
          }
        />
      </article>
      <article data-pricing-plan="enterprise" className={styles.plan}>
        <h3>Enterprise</h3>
        <p className={styles.price}>Custom</p>
        <p className={styles.priceNote}>Quoted for your organization.</p>
        <ul>
          <Included>Volume pricing and usage by agreement</Included>
          <Included>Managed private cloud or on-premises deployment options</Included>
          <Included>Setup and support by agreement</Included>
        </ul>
        <Link href="/contact/enterprise" className={styles.planAction}>
          Contact sales
        </Link>
      </article>
    </div>
  );
}
