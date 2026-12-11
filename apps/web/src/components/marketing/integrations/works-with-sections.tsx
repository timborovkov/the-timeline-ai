import Link from 'next/link';

import styles from '@/components/marketing/integrations/integration-detail.module.css';
import type { WorksWithTool } from '@/components/marketing/integrations/works-with-content';

interface WorksWithGuidanceProps {
  name: string;
  guidance: Pick<WorksWithTool, 'gettingStarted' | 'whenAloneBetter'>;
}

export function WorksWithGuidance({ name, guidance }: WorksWithGuidanceProps) {
  return (
    <section className={styles.section} aria-label={`Choosing how to use ${name}`}>
      <div className={styles.split}>
        <div>
          <h2>Start with the work you need to keep.</h2>
          <p className={styles.statement}>{guidance.gettingStarted}</p>
        </div>
        <div>
          <h2>When {name} is enough.</h2>
          <p className={styles.statement}>{guidance.whenAloneBetter}</p>
        </div>
      </div>
    </section>
  );
}

export function WorksWithSetup({ tool }: { tool: WorksWithTool }) {
  return (
    <>
      {tool.setupSections?.map((section) => (
        <section key={section.id} className={styles.section} aria-labelledby={section.id}>
          <div className={styles.split}>
            <h2 id={section.id} className="scroll-mt-24">
              {section.title}
            </h2>
            <div className="space-y-5 text-base leading-7 text-fg-muted">
              <p>{section.body}</p>
              {section.steps ? (
                <ol className="list-decimal space-y-3 pl-5">
                  {section.steps.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
              ) : null}
              {section.links?.map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  className="block underline underline-offset-4"
                >
                  {link.label}
                </Link>
              ))}
            </div>
          </div>
        </section>
      ))}
    </>
  );
}
