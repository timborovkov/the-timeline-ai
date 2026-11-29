import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { USE_CASE_NAV_ITEMS } from '@/components/marketing/copy';
import {
  findUseCase,
  findUseCaseByRoute,
  USE_CASE_CANONICAL_ROUTES,
  USE_CASE_HUB,
  USE_CASES,
} from '@/components/marketing/use-cases/content';

describe('use-case content', () => {
  it('publishes six distinct jobs plus a hub without inventing customers', () => {
    expect(USE_CASES).toHaveLength(6);
    expect(USE_CASE_CANONICAL_ROUTES).toEqual(USE_CASES.map((useCase) => useCase.route));
    expect(new Set(USE_CASES.map((useCase) => useCase.seoTitle)).size).toBe(6);
    expect(USE_CASE_HUB.route).toBe('/use-cases');

    const copy = JSON.stringify({ hub: USE_CASE_HUB, useCases: USE_CASES });
    expect(copy).not.toMatch(/WhatsApp|Slack Connect|Teams chat/iu);
    const dailyLog = findUseCase('team-daily-log');
    const workHistory = findUseCase('work-history');
    expect(dailyLog?.howItWorks?.join(' ')).toContain('daily brief or weekly overview');
    expect(dailyLog?.faqs[0]?.answer).toContain('A workspace admin manages delivery');
    expect(workHistory?.boundary).toContain('not a timesheet');
    expect(workHistory?.summary).toContain('no separate personal work-history product');
    expect(JSON.stringify(workHistory)).not.toContain('personal recap');
    expect(copy).not.toMatch(/Small teams/u);
    expect(findUseCase('customer-context')?.boundary).toContain(
      'People, company and deal records live in the same work record, so contacts stay current without a separate tool.',
    );
    expect(workHistory?.faqs[0]?.answer).toContain('billable hours');
    expect(JSON.stringify(workHistory)).not.toMatch(
      /seamless|unlock|supercharge|game-changer|fast-paced|whether you're|whether you’re/iu,
    );
    expect(JSON.stringify(workHistory)).not.toContain('—');
    expect(copy).not.toMatch(/testimonial|customer data|Northline/iu);

    for (const useCase of USE_CASES) {
      expect(findUseCase(useCase.slug)).toBe(useCase);
      expect(findUseCaseByRoute(useCase.route)).toBe(useCase);
      expect(useCase.faqs.length).toBeGreaterThanOrEqual(1);
      expect(useCase.screenshots.length).toBeGreaterThanOrEqual(1);
      expect(useCase.relatedRoutes.every((route) => route !== useCase.route)).toBe(true);
    }
  });

  it('keeps the footer aligned with the use-case hub and handoff route', () => {
    expect(USE_CASE_NAV_ITEMS.map((item) => item.href)).toEqual([
      ...USE_CASE_CANONICAL_ROUTES,
      '/solutions/client-project-handoffs',
    ]);
  });
});
