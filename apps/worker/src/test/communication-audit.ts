import type { chatStructured } from '@timeline/shared/llm';

/** Explicit pass-through checker fixture for downstream pipeline tests, not a semantic checker.
 * It keeps every draft and echoes any verdict a fixture scripted on a draft item or claim,
 * judging the rest supported; the deterministic quote check still applies. Checker behavior and failure handling have separate controlled tests.
 * Never used by live evals.
 */
export function controlledCommunicationAuditForSource(rawEventId?: string): typeof chatStructured {
  return (input) => {
    const marker = '\nDRAFT_PROPOSALS_JSON\n';
    const start = input.prompt.lastIndexOf(marker) + marker.length;
    const end = input.prompt.lastIndexOf('\nEND_DRAFT_PROPOSALS_JSON');
    const bundles = JSON.parse(input.prompt.slice(start, end)) as {
      items: { verdict?: string; grounding?: Record<string, unknown>[] }[];
    }[];
    const sources = [
      ...input.prompt
        .slice(0, start - marker.length)
        .matchAll(/<external_content[^>]*event_id="([^"]+)"[^>]*>([\s\S]*?)<\/external_content>/g),
    ];
    const evidence = rawEventId
      ? sources.filter((source) => source[1] === rawEventId).at(-1)
      : sources.at(-1);
    const quote = evidence?.[2]?.trim().slice(0, 200).trim();
    if (!evidence?.[1] || !quote) throw new Error('Missing controlled audit source');
    const pendingMarker = '\nPENDING_AMENDMENTS_JSON\n';
    const candidates = JSON.parse(
      input.prompt.slice(
        input.prompt.lastIndexOf(pendingMarker) + pendingMarker.length,
        input.prompt.lastIndexOf('\nEND_PENDING_AMENDMENTS_JSON'),
      ),
    ) as { id: string }[];
    const coverage = {
      kind: 'other',
      evidence: [{ rawEventId: evidence[1], quote }],
      reason: 'Controlled checker output for a downstream pipeline test.',
    };
    const object = {
      removedDrafts: [],
      bundles: bundles.map((bundle) => ({
        ...bundle,
        items: bundle.items.map((item) => ({
          ...item,
          verdict: item.verdict ?? 'supported',
          grounding: (item.grounding ?? []).map((claim) => ({
            ...claim,
            verdict: claim.verdict ?? 'supported',
          })),
          coverage,
        })),
      })),
      coverage:
        bundles.length || candidates.length
          ? []
          : [{ ...coverage, disposition: 'no_action', existingIds: [] }],
      pendingAmendments: candidates.map((candidate) => ({ id: candidate.id, coverage })),
    };
    return Promise.resolve({
      object: input.schema.parse(object),
      model: 'controlled-audit',
    });
  };
}

export const controlledCommunicationAudit = controlledCommunicationAuditForSource();
