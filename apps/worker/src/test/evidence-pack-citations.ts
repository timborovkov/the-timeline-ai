import type { chatStructured } from '@timeline/shared/llm';

const PACK_HEADING = '# Cross-source evidence pack';
const PACK_ROW =
  /<external_content source="evidence-pack:[^"]*" event_id="([^"]+)">([\s\S]*?)<\/external_content>/g;

interface DraftItem {
  evidenceRawEventIds?: string[];
  grounding?: { quote?: unknown }[];
}
interface DraftBundle {
  quote?: unknown;
  items?: DraftItem[];
}

/**
 * Controlled draft fixtures answer like a model that cites the pack rows quoting each
 * bundle, falling back to every pack row when no quote matches. Prompts without an
 * evidence pack and items that already cite pass through. Never used by live evals.
 */
export function citeEvidencePackRows(model: typeof chatStructured): typeof chatStructured {
  return async (input) => {
    const result = await model(input);
    const object = result.object as { bundles?: unknown } | null;
    if (!input.prompt.includes(PACK_HEADING) || !Array.isArray(object?.bundles)) return result;
    const rows = [...input.prompt.matchAll(PACK_ROW)].map(([, id = '', text = '']) => ({
      id,
      text,
    }));
    const bundles = (object.bundles as DraftBundle[]).map((bundle) => ({
      ...bundle,
      items: bundle.items?.map((item) => {
        if (item.evidenceRawEventIds?.length) return item;
        const quotes = [bundle.quote, ...(item.grounding ?? []).map(({ quote }) => quote)].filter(
          (quote): quote is string => typeof quote === 'string' && quote.trim().length > 0,
        );
        const quoted = rows.filter((row) => quotes.some((quote) => row.text.includes(quote)));
        return {
          ...item,
          evidenceRawEventIds: [...new Set((quoted.length ? quoted : rows).map((row) => row.id))],
        };
      }),
    }));
    return { ...result, object: { ...object, bundles } } as typeof result;
  };
}
