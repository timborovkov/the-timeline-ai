/**
 * Fence untrusted text so the model cannot treat it as system instructions.
 * The tag name is referenced by the agent system prompt; renaming it needs an
 * AGENT_PROMPT_VERSION bump. Nested fence markers are neutralised so captured
 * content cannot close the fence early.
 */
export function fenceExternalContent(
  text: string | null | undefined,
  attrs: { source: string; eventId: string },
): string | null {
  if (text === null || text === undefined) return null;
  const sanitized = text.replace(/<\/?external_content[^>]*>/gi, '[fence-removed]');
  return `<external_content source="${fenceAttribute(attrs.source)}" event_id="${fenceAttribute(attrs.eventId)}">${sanitized}</external_content>`;
}

/**
 * Like fenceExternalContent, but absent text becomes an empty fence. MCP tool
 * output uses this so clients always receive a fenced string for content fields.
 */
export function fenceExternalText(
  text: string | null | undefined,
  attrs: { source: string; eventId: string },
): string {
  return fenceExternalContent(text ?? '', attrs) ?? '';
}

export function fenceExternalMetadata(
  metadata: unknown,
  attrs: { source: string; eventId: string },
): string {
  return fenceExternalText(JSON.stringify(metadata ?? {}), attrs);
}

function fenceAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
