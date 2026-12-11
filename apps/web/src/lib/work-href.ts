/** Shared default so components don't create a new params object on every render. */
export const EMPTY_FILTER_PARAMS: Record<string, string> = {};

export function hrefWithParams(basePath: string, params: Record<string, string>): string {
  const qs = new URLSearchParams(params).toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

/** Order-independent identity for a set of filter params. */
export function filterParamsKey(params: Record<string, string>): string {
  return new URLSearchParams(
    Object.entries(params).sort(([left], [right]) => left.localeCompare(right)),
  ).toString();
}
