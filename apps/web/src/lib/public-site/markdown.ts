import { withLlmsOrigin } from '@/lib/llms-url-references';
import { markdownTwinPath } from '@/lib/public-site/markdown-path';
import { canonicalPublicUrl } from '@/lib/public-site/registry';
import type { PublicDocument, PublicLlmsContentSection } from '@/lib/public-site/types';

export {
  htmlMarkdownAlternatePath,
  htmlPathFromMarkdownPath,
  markdownTwinPath,
  publicDiscoveryRewritePath,
} from '@/lib/public-site/markdown-path';

export const PUBLIC_MARKDOWN_HEADERS = {
  'content-type': 'text/markdown; charset=utf-8',
  'cache-control': 'public, max-age=3600, s-maxage=86400',
} as const;

export function documentHasMarkdownTwin(document: PublicDocument): boolean {
  return (
    document.indexability === 'index' &&
    document.kind !== 'machine' &&
    markdownTwinPath(document.canonicalPath) !== null
  );
}

export function publicDocumentMarkdownUrl(document: PublicDocument, siteUrl: string): string {
  const twin = documentHasMarkdownTwin(document) ? markdownTwinPath(document.canonicalPath) : null;
  return canonicalPublicUrl(siteUrl, twin ?? document.canonicalPath);
}

export function renderPublicLlmsSections(
  sections: readonly PublicLlmsContentSection[],
  headingLevel: 2 | 3 | 4,
): string[] {
  return sections.flatMap((section) => [
    `${'#'.repeat(headingLevel)} ${escapeHeading(section.title)}`,
    ...(section.body ? [escapeInline(section.body)] : []),
    ...(section.items ?? []).map((item) => `- ${escapeInline(item)}`),
    ...(section.links ?? []).map(
      (sectionLink) =>
        `- [${escapeLinkText(sectionLink.label)}](${escapeLinkDestination(sectionLink.href)})`,
    ),
    ...(section.codeBlock ? ['', ...renderCodeBlock(section.codeBlock)] : []),
    '',
  ]);
}

export function renderPublicDocumentMarkdown(document: PublicDocument, siteUrl: string): string {
  const htmlUrl = canonicalPublicUrl(siteUrl, document.canonicalPath);
  const llms = document.llms;
  const heading = llms && llms.fullLabel ? llms.fullLabel : document.title;
  const lines = [`# ${escapeHeading(heading)}`, ''];
  if (llms && llms.fullLabel) {
    lines.push(escapeInline(llms.fullSummary ?? llms.summary), '');
  } else {
    lines.push(escapeInline(document.description), '');
    if (llms) {
      const summary = llms.fullSummary ?? llms.summary;
      if (summary && summary !== document.description) {
        lines.push(escapeInline(summary), '');
      }
    }
  }
  lines.push(
    `HTML: ${htmlUrl}`,
    '',
    'This is an abridged Markdown summary. The linked HTML page contains the complete content.',
    '',
  );
  if (document.kind === 'legal') {
    lines.push(
      'This summary is not the policy or legal terms. Read the complete document at the HTML link above.',
      '',
    );
  }
  if (llms && llms.sections?.length) {
    lines.push(...renderPublicLlmsSections(llms.sections, 2));
  }
  return withLlmsOrigin(`${lines.join('\n').trimEnd()}\n`, siteUrl);
}

export function escapeLinkText(value: string): string {
  return value.replace(/([\\\[\]])/g, '\\$1');
}

export function escapeHeading(value: string): string {
  return escapeInline(value).replace(/^#+\s*/u, '');
}

function escapeLinkDestination(value: string): string {
  return new URL(value)
    .toString()
    .replace(/[()]/gu, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

function renderCodeBlock(codeBlock: { content: string; language?: string }): string[] {
  const backtickRuns = [...codeBlock.content.matchAll(/`+/gu)].map((match) => match[0].length);
  const fence = '`'.repeat(Math.max(3, ...backtickRuns.map((length) => length + 1)));
  return [`${fence}${codeBlock.language ?? ''}`, codeBlock.content, fence];
}

export function escapeInline(value: string): string {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
