import type { ReactNode } from 'react';

import kit from '@/components/marketing/kit/kit.module.css';
import { PublicShell } from '@/components/public-shell';
import { DEFAULT_SUPPORT_EMAIL } from '@/lib/support-links';
import { cn } from '@/lib/utils';

interface LegalPageProps {
  children: ReactNode;
  eyebrow: string;
  title: string;
  description: string;
  className?: string;
}

export function LegalPage({ children, eyebrow, title, description, className }: LegalPageProps) {
  return (
    <PublicShell width="reading" footerLabel="The Timeline legal">
      <main id="main" className="mx-auto max-w-4xl px-4 py-12 sm:px-6 sm:py-16">
        <p className={kit.kicker}>{eyebrow}</p>
        <h1 className="text-3xl font-semibold tracking-tight text-fg sm:text-4xl">{title}</h1>
        <p className="mt-4 max-w-[42.93em] text-base leading-7 text-fg-muted">{description}</p>
        <article
          className={cn(
            'mt-10 max-w-[42.93em] space-y-5 text-sm leading-7 text-fg-muted',
            '[&_a]:rounded-sm [&_a]:text-primary [&_a]:outline-none [&_a]:underline [&_a]:underline-offset-4 [&_a]:[overflow-wrap:anywhere] [&_code]:[overflow-wrap:anywhere] [&_a]:focus-visible:ring-2 [&_a]:focus-visible:ring-ring [&_a]:focus-visible:ring-offset-2 [&_h2]:pt-6 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-fg',
            '[&_li]:ml-5 [&_li]:list-disc [&_strong]:text-fg',
            '[&_table]:w-full [&_table]:table-fixed [&_table]:border-collapse [&_table]:text-left [&_td]:break-words [&_td]:border [&_td]:border-border [&_td]:p-3 [&_td]:align-top',
            '[&_th]:w-1/2 [&_th]:break-words [&_th]:border [&_th]:border-border [&_th]:bg-surface [&_th]:p-3 [&_th]:font-medium [&_th]:text-fg',
            className,
          )}
        >
          {children}
        </article>
      </main>
    </PublicShell>
  );
}

/** The contact in versioned legal documents is part of their accepted text. */
export function LegalContact({ subject }: { subject?: string }) {
  const query = subject ? `?subject=${encodeURIComponent(subject)}` : '';
  return <a href={`mailto:${DEFAULT_SUPPORT_EMAIL}${query}`}>{DEFAULT_SUPPORT_EMAIL}</a>;
}
