import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { USE_CASE_NAV_ITEMS } from '@/components/marketing/copy';
import {
  findUseCase,
  findUseCaseByRoute,
  USE_CASE_CANONICAL_ROUTES,
  USE_CASE_HUB,
  USE_CASE_ROLES,
  USE_CASES,
} from '@/components/marketing/use-cases/content';

describe('use-case content', () => {
  it('publishes three role pages and five feature pages without inventing customers', () => {
    expect(USE_CASE_ROLES.map((useCase) => useCase.slug)).toEqual([
      'founders',
      'consultancies-and-agencies',
      'product-and-team-leads',
    ]);
    expect(USE_CASES.filter((useCase) => useCase.kind === 'feature')).toHaveLength(5);
    expect(USE_CASES.slice(0, USE_CASE_ROLES.length)).toEqual(USE_CASE_ROLES);
    expect(USE_CASE_CANONICAL_ROUTES).toEqual(USE_CASES.map((useCase) => useCase.route));
    expect(new Set(USE_CASES.map((useCase) => useCase.seoTitle)).size).toBe(USE_CASES.length);
    expect(USE_CASE_HUB.route).toBe('/use-cases');

    const copy = JSON.stringify({ hub: USE_CASE_HUB, useCases: USE_CASES });
    expect(copy).not.toMatch(/WhatsApp|Slack Connect|Teams chat/iu);
    // Illustrations say "the pilot" or "the client" instead of invented companies or people.
    expect(copy).not.toMatch(/Acme|Northstar|Northline|Priya|Mika|Elena|Avery/u);
    expect(copy).not.toMatch(/testimonial|customer data|Cursor/iu);
    expect(copy).not.toMatch(
      /seamless|unlock|supercharge|game-changer|fast-paced|whether you're|whether you’re/iu,
    );
    expect(copy).not.toContain('—');
    expect(copy).not.toMatch(/save[sd]? \d|\d+ ?(?:hours|%)/iu);
    expect(findUseCase('founders')?.boundary).toContain('do not record hours');
    expect(findUseCase('consultancies-and-agencies')?.boundary).toContain(
      'People, company and deal records live in the same work record, so contacts stay current without a separate tool.',
    );

    for (const useCase of USE_CASES) {
      expect(findUseCase(useCase.slug)).toBe(useCase);
      expect(findUseCaseByRoute(useCase.route)).toBe(useCase);
      expect(useCase.faqs.length).toBeGreaterThanOrEqual(1);
      expect(useCase.screenshots.length).toBeGreaterThanOrEqual(1);
      expect(useCase.relatedRoutes.every((route) => route !== useCase.route)).toBe(true);
    }
    for (const role of USE_CASE_ROLES) {
      expect(role.title.endsWith('?')).toBe(true);
      expect(role.featureRoutes?.length).toBeGreaterThanOrEqual(2);
      for (const route of role.featureRoutes ?? []) {
        expect(findUseCaseByRoute(route).kind).toBe('feature');
      }
    }
  });

  it('keeps the navigation aligned with role and feature pages, roles first', () => {
    expect(USE_CASE_NAV_ITEMS.map((item) => item.href).sort()).toEqual(
      [...USE_CASE_CANONICAL_ROUTES].sort(),
    );
    expect(USE_CASE_NAV_ITEMS.map((item) => item.group)).toEqual([
      ...Array<string>(3).fill('By role'),
      ...Array<string>(5).fill('By feature'),
    ]);
  });
});
