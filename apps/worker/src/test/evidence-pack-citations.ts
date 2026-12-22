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

function citeRows(object: unknown, rows: { id: string; text: string }[]): unknown {
  const draft = object as { bundles?: unknown } | null;
  if (!Array.isArray(draft?.bundles)) return object;
  const bundles = (draft.bundles as DraftBundle[]).map((bundle) => ({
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
  return { ...draft, bundles };
}

/**
 * Controlled draft fixtures answer like a model that cites the pack rows quoting each
 * bundle, falling back to every pack row when no quote matches. This covers fixtures
 * that return a draft and fixtures that parse one with the call's schema. Prompts
 * without an evidence pack and items that already cite pass through. Never used by
 * live evals.
 */
export function citeEvidencePackRows(model: typeof chatStructured): typeof chatStructured {
  return async (input) => {
    if (!input.prompt.includes(PACK_HEADING)) return model(input);
    const rows = [...input.prompt.matchAll(PACK_ROW)].map(([, id = '', text = '']) => ({
      id,
      text,
    }));
    const schema = Object.create(input.schema, {
      parse: { value: (value: unknown) => input.schema.parse(citeRows(value, rows)) },
    }) as typeof input.schema;
    const result = await model({ ...input, schema });
    return { ...result, object: citeRows(result.object, rows) } as typeof result;
  };
}
