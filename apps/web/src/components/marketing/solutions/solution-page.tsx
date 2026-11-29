import { ArrowRight, ChevronRight } from 'lucide-react';
import Link from 'next/link';

import { DirectAnswer } from '@/components/marketing/editorial/direct-answer';
import { EditorialStructuredData } from '@/components/marketing/editorial/editorial-structured-data';
import styles from '@/components/marketing/editorial/editorial.module.css';
import { MarketingScreenshotBlock } from '@/components/marketing/product-screenshot';
import heading from '@/components/marketing/public-heading.module.css';
import { type SolutionContent } from '@/components/marketing/solutions/content';
import { buildSolutionStructuredData } from '@/components/marketing/solutions/metadata';
import { SolutionPageCta } from '@/components/marketing/solutions/solution-page-cta';
import { SolutionPageRelated } from '@/components/marketing/solutions/solution-page-related';

const focusLink =
  'rounded-sm outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2';

export function SolutionPage({ solution }: { solution: SolutionContent }) {
  return (
    <main id="main" tabIndex={-1} data-solution-route={solution.route}>
      <EditorialStructuredData data={buildSolutionStructuredData(solution)} />
      <article>
        <header className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
          <nav aria-label="Breadcrumb" className="mb-9">
            <ol className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
              <li>
                <Link href="/" className={focusLink}>
                  The Timeline
                </Link>
              </li>
              <li aria-hidden="true">
                <ChevronRight className="size-3.5" />
              </li>
              <li aria-current="page" className="text-fg">
                {solution.shortTitle}
              </li>
            </ol>
          </nav>

          <div className={styles.heroGrid}>
            <div>
              <h1 className={styles.guideTitle}>{solution.title}</h1>
              <p className="mt-7 max-w-2xl text-lg leading-8 text-fg-muted sm:text-xl">
                {solution.summary}
              </p>
              <p className="mt-7 inline-flex min-h-10 items-center border border-border bg-surface px-3 font-mono text-[0.65rem] tracking-[0.1em] text-fg-muted uppercase">
                {solution.audienceLabel}
              </p>
            </div>

            <DirectAnswer answer={solution.answer} />
          </div>
        </header>

        {solution.screenshots && solution.screenshots.length > 0 ? (
          <div className="mx-auto max-w-6xl px-4 pb-14 sm:px-6 sm:pb-20">
            <MarketingScreenshotBlock shots={solution.screenshots} />
          </div>
        ) : null}

        <section className="border-y border-border bg-surface/45" aria-labelledby="problem-title">
          <div className="mx-auto grid max-w-6xl gap-10 px-4 py-14 sm:px-6 sm:py-20 lg:grid-cols-[0.42fr_1fr]">
            <div>
              <h2 id="problem-title" className={`${heading.h2} text-2xl`}>
                Context breaks between systems.
              </h2>
            </div>
            <div
              className={`${styles.readingMeasure} grid gap-5 text-base leading-8 text-fg-muted`}
            >
              {solution.context.map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
            </div>
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
          <h2 className={`${heading.h2} text-2xl`}>What the next owner needs</h2>
          <div className="mt-8 grid gap-6 sm:grid-cols-3">
            {[
              [
                'The promise',
                'Agreed scope, acceptance criteria and the next customer commitment.',
              ],
              [
                'The current work',
                'What is delivered, what remains open and who owns the follow-up.',
              ],
              [
                'The context',
                'The decisions and source conversations that explain the current plan.',
              ],
            ].map(([title, body]) => (
              <div key={title} className="rounded-md border border-border p-6">
                <h3 className="font-medium">{title}</h3>
                <p className="mt-3 text-sm leading-7 text-fg-muted">{body}</p>
              </div>
            ))}
          </div>
          <p className="mt-8 max-w-2xl leading-7 text-fg-muted">
            Ask for a handover from the captured project context, then walk through it with the
            incoming owner. Verify access, deployment state and customer acceptance directly.
          </p>
          <Link
            href="/use-cases/onboarding-and-repeat-questions"
            className="mt-6 inline-flex min-h-11 items-center gap-2 underline underline-offset-4"
          >
            See the project handoff workflow <ArrowRight aria-hidden="true" className="size-4" />
          </Link>
        </section>

        <section className="mx-auto max-w-6xl px-4 pb-12 sm:px-6" aria-label="Handoff questions">
          {solution.faqs.map((faq) => (
            <details key={faq.question} className="border-t border-border py-4">
              <summary className="cursor-pointer py-2 font-medium">{faq.question}</summary>
              <p className="max-w-3xl py-3 text-sm leading-7 text-fg-muted">{faq.answer}</p>
              {faq.more ? (
                <Link href={faq.more.href} className="underline underline-offset-4">
                  {faq.more.label}
                </Link>
              ) : null}
            </details>
          ))}
        </section>
        <SolutionPageRelated related={solution.related} furtherReading={solution.furtherReading} />
        <SolutionPageCta cta={solution.cta} />
      </article>
    </main>
  );
}
