import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { documentHasMarkdownTwin } from '@/lib/public-site/markdown';
import { MARKDOWN_TWIN_HTML_PATHS } from '@/lib/public-site/markdown-twin-paths';

describe('markdown twin path list', () => {
  it('matches the registry documents that serve markdown twins', () => {
    const fromRegistry = PUBLIC_DOCUMENT_REGISTRY.all()
      .filter(documentHasMarkdownTwin)
      .map((document) => document.canonicalPath)
      .sort();
    expect([...MARKDOWN_TWIN_HTML_PATHS].sort()).toEqual(fromRegistry);
  });
});
