import { readFileSync } from 'node:fs';

import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

const headingCss = readFileSync(new URL('./public-heading.module.css', import.meta.url), 'utf8');
const globalsCss = readFileSync(new URL('../../app/globals.css', import.meta.url), 'utf8');
const layoutSource = readFileSync(new URL('../../app/layout.tsx', import.meta.url), 'utf8');
const editorialCss = readFileSync(
  new URL('./editorial/editorial.module.css', import.meta.url),
  'utf8',
);
const homeCss = readFileSync(
  new URL('../../app/(landing)/home.module.css', import.meta.url),
  'utf8',
);
const publicPageCss = readFileSync(new URL('./public-page.module.css', import.meta.url), 'utf8');
const directAnswerSource = readFileSync(
  new URL('./editorial/direct-answer.tsx', import.meta.url),
  'utf8',
);
const sectionHeadingSource = readFileSync(
  new URL('./editorial/editorial-section-heading.tsx', import.meta.url),
  'utf8',
);
const comparePageSource = readFileSync(
  new URL('./compare/compare-page.tsx', import.meta.url),
  'utf8',
);
const guidePageSource = readFileSync(
  new URL('./editorial/guide-page.tsx', import.meta.url),
  'utf8',
);

function headingClassNames(source: string, tag: 'h1' | 'h2' | 'h3'): string[] {
  const matches = source.matchAll(new RegExp(`<${tag}\\b([^>]*)>`, 'g'));
  return [...matches].map((match) => match[1] ?? '');
}

describe('public heading scale', () => {
  it('pins one H1 / H2 / card-heading weight on shared tokens', () => {
    expect(globalsCss).toContain('--public-h1-weight: 600;');
    expect(globalsCss).toContain('--public-display-weight: 520;');
    expect(globalsCss).toContain('--public-h2-weight: 500;');
    expect(globalsCss).toContain('--public-card-heading-weight: 500;');
    expect(headingCss).toContain('font-weight: var(--public-h1-weight);');
    expect(headingCss).toContain('font-weight: var(--public-h2-weight);');
    expect(headingCss).toContain('font-weight: var(--public-card-heading-weight);');
  });

  it('applies the H1 tokens on homepage, guide, compare, and public container titles', () => {
    expect(homeCss).toMatch(/\.heroTitle\s*\{[^}]*font-weight:\s*var\(--public-display-weight\)/);
    expect(editorialCss).toContain('font-weight: var(--public-h1-weight);');
    expect(publicPageCss).toMatch(
      /\.container h1\s*\{[^}]*font-weight:\s*var\(--public-h1-weight\)/,
    );
    expect(guidePageSource).toContain('styles.guideTitle');
    expect(comparePageSource).toContain('styles.guideTitle');
  });

  it('loads Switzer with swap and preload instead of optional first-paint lock-in', () => {
    expect(layoutSource).toMatch(/variable:\s*'--font-switzer'/);
    expect(layoutSource).toMatch(/display:\s*'swap'/);
    expect(layoutSource).toMatch(/preload:\s*true/);
    expect(layoutSource).not.toMatch(/display:\s*'optional'/);
    expect(layoutSource).toContain('switzer.variable');
    expect(layoutSource).toContain('href="/fonts/switzer/Switzer-Variable.woff2"');
    expect(layoutSource).toContain('as="font"');
    expect(globalsCss).toContain('font-family: Switzer;');
    expect(globalsCss).toContain("url('/fonts/switzer/Switzer-Variable.woff2')");
    expect(globalsCss).toMatch(/--font-sans:\s*Switzer, var\(--font-switzer\)/);
  });

  it('keeps DirectAnswer and section headings on shared classes instead of heavier Tailwind weights', () => {
    expect(directAnswerSource).toContain('heading.cardTitle');
    expect(sectionHeadingSource).toContain('heading.h2');
    expect(headingClassNames(directAnswerSource, 'h2').join(' ')).not.toContain('font-semibold');
    expect(headingClassNames(sectionHeadingSource, 'h2').join(' ')).not.toContain('font-semibold');
    expect(headingClassNames(comparePageSource, 'h2').join(' ')).not.toContain('font-semibold');
    expect(headingClassNames(comparePageSource, 'h3').join(' ')).not.toContain('font-semibold');
  });
});
