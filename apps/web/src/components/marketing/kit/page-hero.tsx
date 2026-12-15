import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import type { ComponentProps, ReactNode } from 'react';

import styles from '@/components/marketing/kit/kit.module.css';
import { MarketingContainer } from '@/components/marketing/marketing-layout';
import { cn } from '@/lib/utils';

/** The opening every secondary public page shares: label, title, lede, actions and an optional figure. */
export function PageHero({
  kicker,
  title,
  lede,
  note,
  actions,
  visual,
  className,
  titleClassName,
  ...rest
}: {
  kicker?: ReactNode;
  title: ReactNode;
  lede?: ReactNode;
  note?: ReactNode;
  actions?: ReactNode;
  visual?: ReactNode;
  className?: string;
  titleClassName?: string;
} & Omit<ComponentProps<'header'>, 'title' | 'className'>) {
  const copy = (
    <div>
      {kicker ? <p className={styles.kicker}>{kicker}</p> : null}
      <h1 className={cn(styles.heroTitle, titleClassName)}>{title}</h1>
      {lede ? <p className={styles.heroLede}>{lede}</p> : null}
      {note ? <p className={styles.heroNote}>{note}</p> : null}
      {actions ? <div className={styles.heroActions}>{actions}</div> : null}
    </div>
  );
  return (
    <header className={cn(styles.hero, className)} {...rest}>
      <MarketingContainer>
        {visual ? (
          <div className={styles.heroGrid}>
            {copy}
            <div className={styles.heroVisual}>{visual}</div>
          </div>
        ) : (
          <div className={styles.heroSolo}>{copy}</div>
        )}
      </MarketingContainer>
    </header>
  );
}

export function PublicSection({
  children,
  rule = true,
  tint = false,
  reveal = true,
  className,
  ...rest
}: {
  children: ReactNode;
  rule?: boolean;
  tint?: boolean;
  reveal?: boolean;
  className?: string;
} & ComponentProps<'section'>) {
  return (
    <section
      className={cn(
        styles.section,
        rule && styles.sectionRule,
        tint && styles.sectionTint,
        className,
      )}
      {...rest}
    >
      <MarketingContainer className={reveal ? styles.reveal : undefined}>
        {children}
      </MarketingContainer>
    </section>
  );
}

export function SectionHeading({
  id,
  kicker,
  title,
  lede,
  split = false,
  as: Heading = 'h2',
}: {
  id?: string;
  kicker?: ReactNode;
  title: ReactNode;
  lede?: ReactNode;
  split?: boolean;
  as?: 'h2' | 'h3';
}) {
  return (
    <div className={cn(styles.sectionHeading, split && styles.sectionHeadingSplit)}>
      <div>
        {kicker ? <p className={styles.kicker}>{kicker}</p> : null}
        <Heading id={id} className={styles.sectionTitle}>
          {title}
        </Heading>
      </div>
      {lede ? <p className={styles.sectionLede}>{lede}</p> : null}
    </div>
  );
}

export function ArrowLink({
  href,
  children,
  className,
}: {
  href: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Link href={href} className={cn(styles.textLink, className)}>
      {children}
      <ArrowRight aria-hidden="true" size={16} />
    </Link>
  );
}

export { styles as kit };
