'use client';

import { ChevronDown, Menu } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';

import {
  COMPARE_NAV_ITEMS,
  INTEGRATION_NAV_ITEMS,
  USE_CASE_NAV_ITEMS,
  publicNavItemLabel,
} from '@/components/marketing/copy';
import styles from '@/components/public-navigation.module.css';
import { PublicSessionBranch } from '@/components/public-session-branch';
import { ThemeToggle } from '@/components/theme-toggle';
import { GITHUB_SELF_HOSTING_URL } from '@/lib/support-links';
import { cn } from '@/lib/utils';

const HEADER_NAVIGATION_ITEMS = [
  {
    section: 'product',
    label: 'Product',
    children: [
      { href: '/how-it-works', label: 'How it works', analyticsCta: 'view_how_it_works' },
      { href: '/product-tour', label: 'Product tour' },
      { href: '/agents', label: 'AI agents', analyticsCta: 'view_agents' },
    ],
  },
  {
    section: 'use-cases',
    label: 'Use cases',
    children: USE_CASE_NAV_ITEMS,
  },
  {
    section: 'integrations',
    href: '/integrations',
    label: 'Integrations',
    analyticsCta: 'view_integrations',
  },
  { section: 'pricing', href: '/pricing', label: 'Pricing', analyticsCta: 'view_pricing' },
  {
    section: 'resources',
    label: 'Resources',
    children: [
      { href: '/guides', label: 'Guides' },
      { href: '/help', label: 'Help & setup' },
      { href: '/compare', label: 'Compare' },
      { href: '/faq', label: 'FAQ' },
      { href: '/trust', label: 'Security & privacy' },
    ],
  },
] as const;

const DROPDOWN_SECTIONS: Readonly<Record<string, readonly PublicNavigationSection[]>> = {
  product: ['product', 'how-it-works', 'agents'],
  resources: ['docs', 'guides', 'trust', 'help', 'compare', 'faq'],
};

const FOOTER_PRODUCT_ITEMS = [
  { href: '/', label: 'Product', section: 'product' as const },
  {
    href: '/how-it-works',
    label: 'How it works',
    section: 'how-it-works' as const,
    analyticsCta: 'view_how_it_works',
  },
  {
    href: '/pricing',
    label: 'Pricing',
    section: 'pricing' as const,
    analyticsCta: 'view_pricing',
  },
  {
    href: '/agents',
    label: 'AI agents',
    section: 'agents' as const,
    analyticsCta: 'view_agents',
  },
  { href: '/product-tour', label: 'Product tour', section: 'product' as const },
] as const;

export type PublicNavigationSection =
  | (typeof HEADER_NAVIGATION_ITEMS)[number]['section']
  | (typeof FOOTER_PRODUCT_ITEMS)[number]['section']
  | 'faq'
  | 'help'
  | 'docs'
  | 'use-cases'
  | 'compare'
  | 'trust'
  | 'guides';

interface PublicNavigationItemsProps {
  currentSection?: PublicNavigationSection;
  listClassName?: string;
  itemClassName?: string;
  activeItemClassName?: string;
  onNavigate?: () => void;
}

export function PublicNavigationItems({
  currentSection,
  listClassName,
  itemClassName,
  activeItemClassName,
  onNavigate,
}: PublicNavigationItemsProps) {
  const pathname = usePathname();
  return (
    <ul className={listClassName}>
      {HEADER_NAVIGATION_ITEMS.map((item) => {
        const active =
          currentSection === item.section ||
          (currentSection !== undefined &&
            DROPDOWN_SECTIONS[item.section]?.includes(currentSection) === true);
        const analyticsCta = 'analyticsCta' in item ? item.analyticsCta : undefined;
        if ('children' in item) {
          return (
            <NavDropdown
              key={item.section}
              label={item.label}
              childrenItems={item.children}
              active={active}
              itemClassName={itemClassName}
              activeItemClassName={activeItemClassName}
              onNavigate={onNavigate}
            />
          );
        }

        return (
          <li key={item.section}>
            <Link
              href={item.href}
              aria-current={pathname === item.href ? 'page' : undefined}
              className={cn(itemClassName, active && activeItemClassName)}
              data-public-analytics-cta={analyticsCta}
              onClick={onNavigate}
            >
              {item.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

interface NavChild {
  href: string;
  label: string;
  analyticsCta?: string;
  group?: string;
}

// Each group gets its own list so the mobile two-column grid never splits a label from its links.
function groupChildren(items: readonly NavChild[]) {
  const groups: { label?: string; items: NavChild[] }[] = [];
  for (const item of items) {
    const last = groups.at(-1);
    if (last && last.label === item.group) last.items.push(item);
    else groups.push({ label: item.group, items: [item] });
  }
  return groups;
}

function NavDropdown({
  label,
  childrenItems,
  active,
  itemClassName,
  activeItemClassName,
  onNavigate,
  nested = false,
}: {
  label: string;
  childrenItems: readonly NavChild[];
  active: boolean;
  itemClassName?: string;
  activeItemClassName?: string;
  onNavigate?: () => void;
  nested?: boolean;
}) {
  const pathname = usePathname();
  const detailsRef = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    if (detailsRef.current) detailsRef.current.open = false;
  }, [pathname]);

  useEffect(() => {
    const node = detailsRef.current;
    if (!node) return;

    const closeIfOutside = (event: PointerEvent) => {
      if (!node.open) return;
      if (event.target instanceof Node && node.contains(event.target)) return;
      node.open = false;
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !node.open) return;
      event.preventDefault();
      event.stopPropagation();
      node.open = false;
      node.querySelector('summary')?.focus();
    };

    document.addEventListener('pointerdown', closeIfOutside);
    node.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeIfOutside);
      node.removeEventListener('keydown', closeOnEscape);
    };
  }, []);

  const closeDropdown = () => {
    if (detailsRef.current) detailsRef.current.open = false;
    onNavigate?.();
  };
  return (
    <li className={nested ? styles.mobileDropdown : styles.dropdown}>
      <details
        ref={detailsRef}
        name={nested ? 'public-mobile-group' : 'public-desktop-group'}
        onBlur={(event) => {
          if (
            event.relatedTarget instanceof Node &&
            !event.currentTarget.contains(event.relatedTarget)
          )
            event.currentTarget.open = false;
        }}
      >
        <summary
          className={cn(styles.dropdownSummary, itemClassName, active && activeItemClassName)}
        >
          {label}
          <ChevronDown aria-hidden="true" className={styles.dropdownChevron} />
        </summary>
        <div className={styles.dropdownPanel}>
          {groupChildren(childrenItems).map((group) => (
            <div key={group.label ?? 'items'} className={styles.dropdownSection}>
              {group.label ? <p className={styles.dropdownGroup}>{group.label}</p> : null}
              <ul className={styles.dropdownList}>
                {group.items.map((child) => (
                  <li key={child.href}>
                    <Link
                      href={child.href}
                      aria-current={pathname === child.href ? 'page' : undefined}
                      className={cn(
                        styles.dropdownLink,
                        itemClassName,
                        pathname === child.href && activeItemClassName,
                      )}
                      data-public-analytics-cta={child.analyticsCta}
                      onClick={closeDropdown}
                    >
                      {child.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </details>
    </li>
  );
}

export function PublicFooterColumns({
  currentSection,
  className,
  headingClassName,
  itemClassName,
  activeItemClassName,
}: {
  currentSection?: PublicNavigationSection;
  className?: string;
  headingClassName?: string;
  itemClassName?: string;
  activeItemClassName?: string;
}) {
  return (
    <div className={cn(styles.footerColumns, className)}>
      <section aria-label="Product">
        <p className={cn(styles.footerColumnTitle, headingClassName)}>Product</p>
        <ul className={styles.footerColumnList}>
          {FOOTER_PRODUCT_ITEMS.map((item) => (
            <li key={item.href}>
              <FooterNavLink
                href={item.href}
                label={item.label}
                active={currentSection === item.section}
                itemClassName={itemClassName}
                activeItemClassName={activeItemClassName}
                analyticsCta={'analyticsCta' in item ? item.analyticsCta : undefined}
              />
            </li>
          ))}
        </ul>
      </section>
      <section aria-label="Use cases">
        <p className={cn(styles.footerColumnTitle, headingClassName)}>Use cases</p>
        <ul className={styles.footerColumnList}>
          <li>
            <FooterNavLink
              href="/use-cases"
              label="All use cases"
              active={currentSection === 'use-cases'}
              itemClassName={itemClassName}
              activeItemClassName={activeItemClassName}
              analyticsCta="view_use_cases"
            />
          </li>
          {USE_CASE_NAV_ITEMS.map((item) => (
            <li key={item.href}>
              <FooterNavLink
                href={item.href}
                label={item.label}
                itemClassName={itemClassName}
                activeItemClassName={activeItemClassName}
              />
            </li>
          ))}
        </ul>
      </section>
      <section aria-label="Integrations">
        <p className={cn(styles.footerColumnTitle, headingClassName)}>Integrations</p>
        <ul className={styles.footerColumnList}>
          <li>
            <FooterNavLink
              href="/integrations"
              label="Integrations hub"
              active={currentSection === 'integrations'}
              itemClassName={itemClassName}
              activeItemClassName={activeItemClassName}
              analyticsCta="view_integrations"
            />
          </li>
          {INTEGRATION_NAV_ITEMS.map((item) => (
            <li key={item.href}>
              <FooterNavLink
                href={item.href}
                label={publicNavItemLabel(item)}
                itemClassName={itemClassName}
                activeItemClassName={activeItemClassName}
              />
            </li>
          ))}
        </ul>
      </section>
      <section aria-label="Resources">
        <p className={cn(styles.footerColumnTitle, headingClassName)}>Resources</p>
        <ul className={styles.footerColumnList}>
          {[
            { href: '/guides', label: 'Guides' },
            { href: '/help', label: 'Help & setup' },
            { href: '/faq', label: 'FAQ' },
            { href: '/contact/enterprise', label: 'Enterprise contact' },
            { href: GITHUB_SELF_HOSTING_URL, label: 'Self-hosting' },
            { href: '/help/support', label: 'Contact and support' },
            { href: '/trust', label: 'Trust' },
            { href: '/compare', label: 'Compare' },
          ].map((item) => (
            <li key={item.href}>
              <FooterNavLink
                {...item}
                itemClassName={itemClassName}
                activeItemClassName={activeItemClassName}
              />
            </li>
          ))}
          <li>
            <details className={styles.footerCompare}>
              <summary>
                Compare products{' '}
                <ChevronDown aria-hidden="true" className={styles.dropdownChevron} />
              </summary>
              <ul className={styles.footerColumnList}>
                {COMPARE_NAV_ITEMS.map((item) => (
                  <li key={item.href}>
                    <FooterNavLink
                      href={item.href}
                      label={item.label.replace('The Timeline vs ', 'vs ')}
                      itemClassName={itemClassName}
                      activeItemClassName={activeItemClassName}
                    />
                  </li>
                ))}
              </ul>
            </details>
          </li>
        </ul>
      </section>
    </div>
  );
}

function FooterNavLink({
  href,
  label,
  itemClassName,
  activeItemClassName,
  analyticsCta,
}: {
  href: string;
  label: string;
  active?: boolean;
  itemClassName?: string;
  activeItemClassName?: string;
  analyticsCta?: string;
}) {
  const active = usePathname() === href;
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={cn(itemClassName, active && activeItemClassName)}
      data-public-analytics-cta={
        analyticsCta ?? (href === '/help/support' ? 'contact_support' : undefined)
      }
    >
      {label}
    </Link>
  );
}

export function PublicNavigationDisclosure({
  currentSection,
  className,
  showAccountActions = true,
}: {
  currentSection?: PublicNavigationSection;
  className?: string;
  showAccountActions?: boolean;
}) {
  const pathname = usePathname();
  const disclosureRef = useRef<HTMLDetailsElement>(null);
  const closeDisclosure = () => {
    if (disclosureRef.current) disclosureRef.current.open = false;
  };

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      const disclosure = disclosureRef.current;
      if (event.key !== 'Escape' || !disclosure?.open) return;
      disclosure.open = false;
      disclosure.querySelector('summary')?.focus();
    };
    const closeOutside = (event: PointerEvent) => {
      const node = disclosureRef.current;
      if (node?.open && event.target instanceof Node && !node.contains(event.target))
        node.open = false;
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('keydown', closeOnEscape);
      document.removeEventListener('pointerdown', closeOutside);
    };
  }, []);

  useEffect(() => {
    if (disclosureRef.current) disclosureRef.current.open = false;
  }, [pathname]);

  return (
    <details
      ref={disclosureRef}
      className={cn('relative', className)}
      onBlur={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          event.currentTarget.open = false;
      }}
    >
      {/* Native details/summary expose expanded state; keep a stable name so
          no-JS and pre-hydration opens stay accurate for assistive tech. */}
      <summary aria-label="Menu" className={styles.menuTrigger}>
        <Menu aria-hidden="true" className={styles.menuTriggerIcon} />
      </summary>
      <nav aria-label="Public navigation menu" className={styles.mobilePanel}>
        <MobileNavigationItems currentSection={currentSection} onNavigate={closeDisclosure} />
        <div className="mt-2 flex items-center justify-between gap-3 border-t border-border px-3 pt-2">
          {showAccountActions ? (
            <PublicSessionBranch
              signedOut={
                <Link
                  href="/sign-in"
                  data-public-analytics-cta="sign_in"
                  onClick={closeDisclosure}
                  className="flex min-h-11 items-center rounded-sm text-sm font-medium text-fg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg"
                >
                  Sign in
                </Link>
              }
              signedIn={<span className="text-sm font-medium text-fg-muted">Appearance</span>}
            />
          ) : (
            <span className="text-sm font-medium text-fg-muted">Appearance</span>
          )}
          <ThemeToggle />
        </div>
      </nav>
    </details>
  );
}

function MobileNavigationItems({
  currentSection,
  onNavigate,
}: {
  currentSection?: PublicNavigationSection;
  onNavigate: () => void;
}) {
  const pathname = usePathname();
  const linkClass =
    'flex min-h-11 items-center rounded-sm px-3 text-sm font-medium text-fg-muted outline-none hover:bg-surface-2 hover:text-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg';

  return (
    <ul className="grid gap-1">
      {HEADER_NAVIGATION_ITEMS.map((item) => {
        const active =
          currentSection === item.section ||
          (currentSection !== undefined &&
            DROPDOWN_SECTIONS[item.section]?.includes(currentSection) === true);
        if ('children' in item) {
          return (
            <NavDropdown
              key={item.section}
              label={item.label}
              childrenItems={item.children}
              active={active}
              itemClassName={linkClass}
              activeItemClassName="bg-surface-2 text-fg"
              onNavigate={onNavigate}
              nested
            />
          );
        }

        return (
          <li key={item.section}>
            <Link
              href={item.href}
              aria-current={pathname === item.href ? 'page' : undefined}
              className={cn(linkClass, active && 'bg-surface-2 text-fg')}
              data-public-analytics-cta={'analyticsCta' in item ? item.analyticsCta : undefined}
              onClick={onNavigate}
            >
              {item.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
