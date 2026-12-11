import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  EDITORIAL_CANONICAL_ROUTES,
  EDITORIAL_GUIDES,
  EDITORIAL_MACHINE_SUMMARIES,
  findEditorialGuide,
} from '@/components/marketing/editorial/content';
import {
  EDITORIAL_CAPTURE_SURFACES,
  NATIVE_EDITORIAL_PROVIDERS,
} from '@/components/marketing/editorial/guide-types';

// Assert route and representation contracts, rather than minimum article length
// or exact prose that would force every topic into the same template.
describe('editorial content model', () => {
  it('retains discoverable routes with unique slugs and machine summaries', () => {
    expect(EDITORIAL_GUIDES).toHaveLength(13);
    expect(new Set(EDITORIAL_CANONICAL_ROUTES).size).toBe(EDITORIAL_CANONICAL_ROUTES.length);
    expect(EDITORIAL_MACHINE_SUMMARIES).toHaveLength(EDITORIAL_CANONICAL_ROUTES.length);
    for (const guide of EDITORIAL_GUIDES) {
      expect(findEditorialGuide(guide.slug)).toBe(guide);
      expect(guide.route).toBe(`/guides/${guide.slug}`);
      expect(guide.machineSummary).toBe(guide.summary);
      for (const route of guide.relatedRoutes) expect(EDITORIAL_CANONICAL_ROUTES).toContain(route);
    }
  });

  it('keeps optional examples and comparisons structurally complete', () => {
    const providers = new Set<string>([
      ...NATIVE_EDITORIAL_PROVIDERS,
      ...EDITORIAL_CAPTURE_SURFACES,
    ]);
    for (const guide of EDITORIAL_GUIDES) {
      for (const provider of guide.nativeConnectors) expect(providers.has(provider)).toBe(true);
      if (guide.comparison) {
        for (const row of guide.comparison.rows)
          expect(row.cells).toHaveLength(guide.comparison.columns.length);
      }
      if (guide.exampleTable) {
        for (const row of guide.exampleTable.rows)
          expect(row).toHaveLength(guide.exampleTable.columns.length);
      }
      expect(guide.diagram.sources.length).toBeGreaterThan(0);
      expect(guide.diagram.citations).toHaveLength(guide.diagram.sources.length);
      expect(guide.workflow.length).toBeGreaterThan(0);
      expect(guide.cta.href).toBe('/sign-up');
    }
  });

  it('keeps audience and history boundaries in the relevant guides', () => {
    const telegram = JSON.stringify(findEditorialGuide('telegram-summary-bot-for-work-groups'));
    expect(telegram).toContain('team-visible');
    expect(telegram).toContain('workspace daily update');
    expect(telegram).toContain('Older group history is not imported');
    const drive = JSON.stringify(findEditorialGuide('search-slack-and-google-drive-together'));
    expect(drive).toContain('latest extracted text');
    expect(drive).toContain('not a complete archive');
    const agent = JSON.stringify(findEditorialGuide('shared-team-memory-for-claude-code'));
    expect(agent).toContain('/help/agents');
    expect(agent).toContain('capture permission');
    expect(agent).toContain('does not itself change');
  });
});
