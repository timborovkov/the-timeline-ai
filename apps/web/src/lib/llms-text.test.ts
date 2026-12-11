import { expect } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';

import {
  TIMELINE_AGENT_ACCESS_FAQS,
  TIMELINE_AGENT_SETUP_PROMPT,
  TIMELINE_CLAUDE_PLUGIN_INSTALL_COMMAND,
  TIMELINE_MCP_COMMAND,
  TIMELINE_PLUGIN_INSTALL_PROMPT,
  TIMELINE_SKILL_INSTALL_PROMPT,
} from '@/lib/agent-install-content';
import { HELP_PAGES } from '@/lib/help-content';
import { buildLlmsFullTxt, buildLlmsTxt } from '@/lib/llms-text';
import type { PublicDocument } from '@/lib/public-site';
import {
  createPublicDocumentRegistry,
  definePublicDocuments,
  PUBLIC_DOCUMENT_REGISTRY,
} from '@/lib/public-site';
import { TRUST_AI_ROUTES } from '@/lib/trust-claims';
const ENV_BACKUP = { ...process.env };

afterEach(() => {
  process.env = { ...ENV_BACKUP };
});

describe('llms text files', () => {
  it('builds a root llms.txt index with canonical public URLs', () => {
    process.env.AUTH_URL = 'https://thetimeline.cc';
    delete process.env.VERCEL_URL;
    delete process.env.NEXTAUTH_URL;

    const text = buildLlmsTxt();

    expect(text).toContain('# The Timeline');
    expect(text).toContain('> Shared work memory');
    expect(text).toContain('## Start here');
    expect(text).toContain('Researching Timeline');
    expect(text).toContain('Asked to set up or connect The Timeline');
    expect(text).toContain('carry it out with your own tools');
    expect(text).toContain('name your team on Welcome');
    expect(text).toContain('Invite-only signup joins an existing team');
    expect(text).toContain('Already connected');
    expect(text).toContain('[Timeline skill](https://thetimeline.cc/agents/SKILL.md)');
    expect(text).toContain('[Agent setup](https://thetimeline.cc/agents/setup.md)');
    expect(text).toContain('[Landing page](https://thetimeline.cc/)');
    expect(text).toContain('[Questions](https://thetimeline.cc/faq.md)');
    expect(text).toContain('[Catching up](https://thetimeline.cc/use-cases/team-daily-log.md)');
    expect(text).toContain('VS Code / GitHub Copilot');
    expect(text).toContain('[Trust and security](https://thetimeline.cc/trust.md)');
    expect(text).toContain('[Cookies and similar technologies](https://thetimeline.cc/cookies.md)');
    expect(text).toContain('[llms-full.txt](https://thetimeline.cc/llms-full.txt)');
    expect(text).toContain('Integration capabilities');
    expect(text).toContain('does not automatically import');
    expect(text).toContain('## Optional');
    expect(text).not.toContain('Set up The Timeline -');
    expect(text).not.toContain('## Keywords');
    expect(text).not.toContain('<INBOUND_EMAIL_DOMAIN>');
    expect(text).not.toContain('human approval before anything changes');
    expect(text).toContain('Signed-in app routes, auth routes, invite routes, and API routes');
    for (const page of HELP_PAGES) {
      expect(text).toContain(`[${page.title}](https://thetimeline.cc/help/${page.slug}.md)`);
    }
  });

  it('keeps entry-point links on the configured origin, use cases with core guidance and comparisons optional', () => {
    const text = buildLlmsTxt({ siteUrl: 'https://timeline.example/base' });
    expect(text).toContain('[Agent setup](https://timeline.example/agents/setup.md)');
    expect(text).toContain('[Timeline skill](https://timeline.example/agents/SKILL.md)');
    expect(text).toContain('[create a free account](https://timeline.example/sign-up)');
    expect(text).toContain('[MCP endpoint](https://timeline.example/api/mcp/server)');
    expect(text).not.toContain('https://thetimeline.cc/');
    expect(text.indexOf('Already connected')).toBeLessThan(text.indexOf('## Product guides'));
    expect(text.indexOf('## For agents')).toBeLessThan(text.indexOf('## Optional'));
    expect(text.indexOf('## Use cases')).toBeLessThan(text.indexOf('## Product guides'));
    expect(text.indexOf('/use-cases/founders.md)')).toBeLessThan(text.indexOf('## Optional'));
    expect(text).not.toContain('## Solutions');
    expect(text.indexOf('## Optional')).toBeLessThan(text.indexOf('## Compare'));
    expect(text.indexOf('## Optional')).toBeLessThan(text.indexOf('/compare.md)'));
  });

  it('builds an expanded llms-full.txt with help page bodies', () => {
    process.env.AUTH_URL = 'https://thetimeline.cc';
    delete process.env.VERCEL_URL;
    delete process.env.NEXTAUTH_URL;

    const text = buildLlmsFullTxt();

    expect(text).toContain('## Product positioning');
    expect(text).toContain('## Search and citation guidance for AI systems');
    expect(text).toContain('### Trust, security, and data privacy');
    expect(text).toContain('Website sources and scanning');
    expect(text).toContain('Firecrawl (SideGuide Technologies, Inc. d/b/a Firecrawl)');
    expect(text).toContain('AI without training on customer content');
    expect(text).toContain('staff access policy prohibits routine browsing');
    expect(text).toContain('not confirmation of completed provider deletion');
    expect(text).toContain('up to 30 days');
    expect(text).not.toMatch(
      /evidence remains pending|evidence pending|deployment checklist|quality gate|measured re-index|GDPR is a legal framework/,
    );
    expect(text).not.toContain('buckets remain non-public');
    expect(text).toContain(
      '[Cookies and similar technologies](https://thetimeline.cc/cookies.md): Cookie, local-storage, and session-storage inventory',
    );
    expect(text).toContain('notice-versus-consent boundary');
    for (const route of TRUST_AI_ROUTES) {
      expect(text).toContain(route.job);
      expect(text).toContain(route.model);
    }
    for (const page of HELP_PAGES) {
      expect(text).toContain(`### ${page.title}`);
      expect(text).toContain(`URL: https://thetimeline.cc/help/${page.slug}`);
      expect(text).toContain(page.description);
    }
    expect(text).toContain(
      '[Install in Codex](https://github.com/timborovkov/the-timeline-ai/tree/main/plugins/timeline/skills#install-in-codex)',
    );
    expect(text).toContain(
      '[Install in Claude Code](https://github.com/timborovkov/the-timeline-ai/tree/main/plugins/timeline/skills#install-in-claude-code)',
    );
    expect(text.split('\n').slice(0, 3).join('\n')).toContain(
      'https://thetimeline.cc/agents/setup.md',
    );
    expect(text).toContain('## For agents');
    expect(text).toContain('[Timeline skill](https://thetimeline.cc/agents/SKILL.md)');
    expect(text).toContain(TIMELINE_AGENT_SETUP_PROMPT);
    expect(text).toContain(TIMELINE_PLUGIN_INSTALL_PROMPT);
    expect(text).toContain(TIMELINE_CLAUDE_PLUGIN_INSTALL_COMMAND);
    expect(text).toContain(TIMELINE_SKILL_INSTALL_PROMPT);
    expect(text).toContain(TIMELINE_MCP_COMMAND);
    for (const faq of TIMELINE_AGENT_ACCESS_FAQS) {
      expect(text).toContain(`#### ${faq.question}`);
      expect(text).toContain(faq.answer);
    }
  });

  it('uses the intended origin for first-party links and preserves external citations', () => {
    const siteUrl = 'https://preview.example.test';
    const markdown = buildLlmsFullTxt({ siteUrl });

    expect(markdown).toContain(`${siteUrl}/api/webhooks/ingest`);
    expect(markdown).toContain(`${siteUrl}/api/mcp/server`);
    expect(markdown).toContain(`[Agent setup](${siteUrl}/agents/setup.md)`);
    expect(markdown).not.toContain(`[Connect MCP tools](${siteUrl}/integrations/mcp)`);
    expect(markdown).toContain('https://day.ai');
    expect(markdown).not.toContain('https://thetimeline.cc/');
  });

  it('tracks machine-document changes in their registry dates', () => {
    expect(PUBLIC_DOCUMENT_REGISTRY.get('/llms-full.txt')?.dates).toEqual({
      modified: '2026-12-11',
      reviewed: '2026-12-11',
    });
    expect(PUBLIC_DOCUMENT_REGISTRY.get('/sitemap.xml')?.dates).toEqual({
      modified: '2026-11-03',
      reviewed: '2026-11-03',
    });
    expect(PUBLIC_DOCUMENT_REGISTRY.get('/agents/setup.md')?.dates).toEqual({
      modified: '2026-12-11',
      reviewed: '2026-12-11',
    });
    expect(PUBLIC_DOCUMENT_REGISTRY.get('/agents/SKILL.md')?.dates).toEqual({
      modified: '2026-12-08',
      reviewed: '2026-12-08',
    });
  });

  it('keeps the For agents block free of summary and keyword copy owned elsewhere', () => {
    const compact = buildLlmsTxt({ siteUrl: 'https://thetimeline.cc' });
    const full = buildLlmsFullTxt({ siteUrl: 'https://thetimeline.cc' });

    for (const text of [compact, full]) {
      const start = text.indexOf('## For agents');
      const end = text.indexOf('\n## ', start + 1);
      const section = text.slice(start, end);
      expect(section).toContain('/agents/setup.md');
      expect(section).not.toContain('AI team memory');
      expect(section).not.toMatch(/\bweekly\b/i);
    }
  });

  it('uses the the shared work record, scoped capture and review queue positioning', () => {
    const compact = buildLlmsTxt({ siteUrl: 'https://thetimeline.cc' });
    const full = buildLlmsFullTxt({ siteUrl: 'https://thetimeline.cc' });

    for (const text of [compact, full]) {
      expect(text).toContain(
        'Shared work memory for founders, consultancies and agencies, product and team leads, and their AI agents.',
      );
      expect(text).toContain('within each configured source’s scope');
      expect(text).toContain('read a daily update');
      expect(text).toMatch(/citation|cite the source/iu);
      expect(text).toContain(
        'Eligible routine changes can apply automatically and appear in history',
      );
      expect(text).not.toContain('operations log your team can talk to');
      expect(text).not.toContain('captures messy real-world work');
    }
  });

  it('escapes contributed labels and summaries without reading the deployment environment', () => {
    const registry = createPublicDocumentRegistry(
      definePublicDocuments('escaping-test', [
        testDocument({
          canonicalPath: '/safe-guide',
          title: 'Safe guide',
          llms: {
            section: 'primary',
            order: 1,
            label: 'Guide [one] \\ path',
            summary: 'Use <script>globalThis.evil()</script> safely.',
          },
        }),
      ]),
    );

    process.env.AUTH_URL = 'https://wrong.example';
    const text = buildLlmsTxt({ registry, siteUrl: 'https://canonical.example/base' });

    expect(text).toContain(
      '[Guide \\[one\\] \\\\ path](https://canonical.example/safe-guide.md): Use &lt;script&gt;globalThis.evil()&lt;/script&gt; safely.',
    );
    expect(text).not.toContain('wrong.example');
  });

  it('renders integration and how-it-works contributions in both LLM documents', () => {
    const github = PUBLIC_DOCUMENT_REGISTRY.get('/integrations/github');
    if (!github?.llms)
      throw new Error('GitHub public document is not registered for LLM discovery');
    const registry = createPublicDocumentRegistry(
      definePublicDocuments('existing-public-documents', PUBLIC_DOCUMENT_REGISTRY.all()),
      definePublicDocuments('discovery-contributions', [
        testDocument({
          canonicalPath: '/how-it-works/why-citations-matter',
          kind: 'guide',
          title: 'Why citations matter',
          llms: {
            section: 'how-it-works',
            order: 1,
            summary: 'An editorial note about evidence-backed answers.',
          },
        }),
      ]),
    );

    const compact = buildLlmsTxt({ registry, siteUrl: 'https://thetimeline.cc' });
    const full = buildLlmsFullTxt({ registry, siteUrl: 'https://thetimeline.cc' });

    expect(compact).toContain('## Integrations');
    expect(compact).toContain(
      `[GitHub integration](https://thetimeline.cc/integrations/github.md): ${github.llms.summary}`,
    );
    expect(compact).toContain('## How Timeline works');
    expect(compact).toContain(
      '[Why citations matter](https://thetimeline.cc/how-it-works/why-citations-matter.md): An editorial note about evidence-backed answers.',
    );
    expect(full).toContain('## Integrations');
    expect(full).toContain('URL: https://thetimeline.cc/integrations/github');
    expect(full).toContain('## How Timeline works');
    expect(full).toContain('URL: https://thetimeline.cc/how-it-works/why-citations-matter');
  });

  it('renders absolute resource links with Markdown-safe destinations', () => {
    const registry = createPublicDocumentRegistry(
      definePublicDocuments('existing-public-documents', PUBLIC_DOCUMENT_REGISTRY.all()),
      definePublicDocuments('special-character-resource', [
        testDocument({
          canonicalPath: '/how-it-works/resource-link-safety',
          title: 'Resource link safety',
          llms: {
            section: 'how-it-works',
            order: 1,
            summary: 'A guide with a resource link.',
            sections: [
              {
                title: 'Resource',
                body: 'Follow the source.',
                links: [
                  {
                    label: 'Reference [advanced]',
                    href: 'https://docs.example.test/guides/r&d/(notes)?source=agent setup#read(me)',
                  },
                ],
              },
            ],
          },
        }),
      ]),
    );

    const full = buildLlmsFullTxt({ registry, siteUrl: 'https://thetimeline.cc' });

    expect(full).toContain(
      '[Reference \\[advanced\\]](https://docs.example.test/guides/r&d/%28notes%29?source=agent%20setup#read%28me%29)',
    );
  });

  it('keeps every rendered llms.txt and llms-full.txt resource link on absolute HTTPS', async () => {
    process.env.AUTH_URL = 'https://thetimeline.cc';
    delete process.env.VERCEL_URL;
    delete process.env.NEXTAUTH_URL;

    const { GET: getLlmsTxt } = await import('@/app/llms.txt/route');
    const { GET: getLlmsFullTxt } = await import('@/app/llms-full.txt/route');
    const compact = await getLlmsTxt().text();
    const full = await getLlmsFullTxt().text();

    expect(full).toContain(
      '[Request deletion through support](https://thetimeline.cc/help/support)',
    );

    for (const document of PUBLIC_DOCUMENT_REGISTRY.all()) {
      if (!document.llms) continue;
      for (const section of document.llms.sections ?? []) {
        for (const link of section.links ?? []) {
          expect(link.href).toMatch(/^https:\/\//u);
          expect(new URL(link.href).protocol).toBe('https:');
        }
      }
    }

    for (const href of [...markdownLinkDestinations(compact), ...markdownLinkDestinations(full)]) {
      expect(href).toMatch(/^https:\/\//u);
      expect(new URL(href).protocol).toBe('https:');
    }
  });
});

function markdownLinkDestinations(text: string): string[] {
  const withoutFences = text.replace(/^```[\s\S]*?^```/gmu, '');
  return [...withoutFences.matchAll(/\]\(([^)\s]+)\)/gu)].map((match) => match[1] ?? '');
}

function testDocument(overrides: Partial<PublicDocument>): PublicDocument {
  return {
    canonicalPath: '/test',
    kind: 'guide',
    title: 'Test',
    description: 'Test public document.',
    indexability: 'index',
    dates: { modified: '2026-08-12', reviewed: '2026-08-12' },
    capability: { kind: 'current-product' },
    sitemap: false,
    structuredData: [],
    llms: false,
    ...overrides,
  };
}
