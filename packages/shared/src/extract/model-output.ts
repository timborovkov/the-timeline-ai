/** Dense events can state many facts; extra ones are dropped rather than failing validation. */
export const MAX_EXTRACTED_FACTS = 40;
export const MAX_FACT_MENTIONS = 20;

export function normalizeExtractionModelOutput(value: unknown): unknown {
  const candidate = Array.isArray(value) ? { facts: value } : value;
  if (!candidate || typeof candidate !== 'object') return value;
  const row = candidate as Record<string, unknown>;
  const facts = Array.isArray(row.facts) ? (row.facts as unknown[]) : null;
  return {
    ...row,
    ...(facts
      ? {
          facts: facts.slice(0, MAX_EXTRACTED_FACTS).map((fact) => {
            if (!fact || typeof fact !== 'object') return fact;
            const factRow = fact as Record<string, unknown>;
            const mentions: unknown = factRow.mentions ?? factRow.entities;
            return {
              ...factRow,
              statement: factRow.statement ?? factRow.text,
              mentions: Array.isArray(mentions) ? mentions.slice(0, MAX_FACT_MENTIONS) : mentions,
              ...(Array.isArray(factRow.entities)
                ? { entities: factRow.entities.slice(0, MAX_FACT_MENTIONS) }
                : {}),
            };
          }),
        }
      : {}),
    choice: row.choice ?? row.candidate_index ?? row.candidateIndex ?? row.index,
  };
}
