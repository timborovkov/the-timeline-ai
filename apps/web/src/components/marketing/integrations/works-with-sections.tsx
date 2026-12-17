import Link from 'next/link';

import styles from '@/components/marketing/integrations/integration-detail.module.css';
import type { WorksWithTool } from '@/components/marketing/integrations/works-with-content';
import kit from '@/components/marketing/kit/kit.module.css';
import { PublicSection } from '@/components/marketing/kit/page-hero';
import { cn } from '@/lib/utils';

interface WorksWithGuidanceProps {
  name: string;
  guidance: Pick<WorksWithTool, 'gettingStarted' | 'whenAloneBetter'>;
}

export function WorksWithGuidance({ name, guidance }: WorksWithGuidanceProps) {
  return (
    <PublicSection aria-label={`Choosing how to use ${name}`}>
      <div className={styles.twoUp}>
        <div className={cn(kit.panel, styles.block, styles.blockLead)}>
          <h2 className={styles.blockTitle}>Start with the work you need to keep.</h2>
          <p>{guidance.gettingStarted}</p>
        </div>
        <div className={cn(kit.panel, styles.block)}>
          <h2 className={styles.blockTitle}>When {name} is enough.</h2>
          <p>{guidance.whenAloneBetter}</p>
        </div>
      </div>
    </PublicSection>
  );
}

export function WorksWithSetup({ tool }: { tool: WorksWithTool }) {
  return (
    <>
      {tool.setupSections?.map((section) => (
        <PublicSection key={section.id} aria-labelledby={section.id}>
          <div className={styles.split}>
            <h2 id={section.id} className={styles.splitTitle}>
              {section.title}
            </h2>
            <div className={styles.prose}>
              <p>{section.body}</p>
              {section.steps ? (
                <ol className={styles.steps}>
                  {section.steps.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
              ) : null}
              {section.links?.map((link) => (
                <Link key={link.href} href={link.href} className={styles.link}>
                  {link.label}
                </Link>
              ))}
            </div>
          </div>
        </PublicSection>
      ))}
    </>
  );
}
