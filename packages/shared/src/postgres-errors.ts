/**
 * The SQLSTATE and constraint behind a failed statement. Drizzle wraps driver
 * errors, so the code is on a `cause`. postgres.js names the constraint
 * `constraint_name`; PGlite names it `constraint`.
 */
export function postgresError(error: unknown): { code: string; constraint: string | null } | null {
  let current = error;
  for (let depth = 0; depth < 6 && current && typeof current === 'object'; depth += 1) {
    const record = current as Record<string, unknown>;
    if (typeof record.code === 'string' && /^[0-9A-Z]{5}$/.test(record.code)) {
      const constraint = record.constraint_name ?? record.constraint;
      return { code: record.code, constraint: typeof constraint === 'string' ? constraint : null };
    }
    current = record.cause;
  }
  return null;
}
