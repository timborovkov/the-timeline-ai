/** Extracted text is Markdown-ish with inline HTML; excerpts read as plain prose. */
export function plainExcerpt(text: string): string {
  return text
    .replace(/<[^>]+>/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/(\*\*|__|\*|_)(\S[^*_]*?\S|\S)\1/g, '$2')
    .replace(/\s+/g, ' ')
    .trim();
}
