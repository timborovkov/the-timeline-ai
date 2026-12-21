/**
 * JSON with object keys sorted, for content fingerprints. Stored hashes depend
 * on its exact output: unlike `stableJson`, it follows `JSON.stringify` for
 * `toJSON`, undefined array entries and integer-like key order.
 */
export function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, val: unknown) => {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const record = val as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(record)
          .sort()
          .map((key) => [key, record[key]]),
      );
    }
    return val;
  });
}
