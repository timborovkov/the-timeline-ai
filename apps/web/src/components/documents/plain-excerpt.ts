/** Extracted text is Markdown-ish with inline HTML; excerpts read as plain prose. */
export function plainExcerpt(text: string): string {
  return (
    text
      // Only real tags, so `a<b and c>d` or `<jane@example.com>` survive.
      .replace(/<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/gi, '')
      .replace(/^#{1,6}\s+/gm, '')
      // Emphasis delimiters must sit at word edges, so snake_case and a*b*c survive.
      .replace(/(^|[^\w*])(\*\*|__|\*|_)(?=\S)(.+?)(?<=\S)\2(?![\w*])/g, '$1$3')
      .replace(/\s+/g, ' ')
      .trim()
  );
}
