'use client';

import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, type ReactNode } from 'react';

import styles from '@/components/help/help.module.css';
import { PublicShell } from '@/components/public-shell';
import { findHelpPage, HELP_GROUPS } from '@/lib/help-content';

interface HelpShellProps {
  children: ReactNode;
}

export function HelpShell({ children }: HelpShellProps) {
  const currentPath = usePathname();
  const guideNavRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const guideNav = guideNavRef.current;

    if (!guideNav) return;

    const centerActiveGuide = () => {
      const activeGuide = guideNav.querySelector<HTMLAnchorElement>('[aria-current="page"]');
      if (!activeGuide) return;
      if (guideNav.scrollWidth <= guideNav.clientWidth) return;

      const activeRect = activeGuide.getBoundingClientRect();
      const navRect = guideNav.getBoundingClientRect();
      const centeredScrollLeft =
        guideNav.scrollLeft +
        activeRect.left -
        navRect.left -
        (guideNav.clientWidth - activeRect.width) / 2;
      const maxScrollLeft = guideNav.scrollWidth - guideNav.clientWidth;

      guideNav.scrollLeft = Math.min(maxScrollLeft, Math.max(0, centeredScrollLeft));
    };

    centerActiveGuide();
    const frame = window.requestAnimationFrame(centerActiveGuide);
    window.addEventListener('resize', centerActiveGuide);

    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(centerActiveGuide);
    if (resizeObserver) {
      resizeObserver.observe(guideNav);
      for (const guide of guideNav.querySelectorAll('a')) resizeObserver.observe(guide);
    }

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', centerActiveGuide);
      resizeObserver?.disconnect();
    };
  }, [currentPath]);

  const navLink = (href: string, label: string) => {
    const active =
      currentPath === href || (href === '/help/support' && currentPath === '/help/contact');
    return (
      <Link
        key={href}
        href={href}
        className={styles.navLink}
        aria-current={active ? 'page' : undefined}
      >
        {label}
      </Link>
    );
  };

  return (
    <PublicShell footerLabel="The Timeline help" currentSection="help">
      <div className={styles.shell}>
        <div className={styles.layout}>
          <aside className={styles.sidebar}>
            <Link href="/app" className={styles.backLink}>
              <ArrowLeft aria-hidden="true" className="size-4" />
              Back to workspace
            </Link>
            <nav ref={guideNavRef} aria-label="Help guides" className={styles.nav}>
              <div className={styles.navGroup}>{navLink('/help', 'Overview')}</div>
              {HELP_GROUPS.map((group) => (
                <div key={group.id} className={styles.navGroup}>
                  <p className={styles.navGroupLabel}>{group.title}</p>
                  {group.slugs.map((slug) => {
                    const page = findHelpPage(slug);
                    return page ? navLink(`/help/${page.slug}`, page.title) : null;
                  })}
                </div>
              ))}
              <div className={styles.navGroup}>{navLink('/help/support', 'Support')}</div>
            </nav>
          </aside>
          <main id="main" className={styles.main}>
            {children}
          </main>
        </div>
      </div>
    </PublicShell>
  );
}
