import type { TimelineMomentHeaderRow } from '#src/timeline-moments/header.js';

export type AddressableMoment = TimelineMomentHeaderRow & { legacyKeys: string[] };

/** Private and specific-people moments carry an audience token after their key. */
const AUDIENCE_SUFFIX = /~[pu][0-9a-f]{16}$/;

/**
 * Resolves public ids to moments. A current key wins; a legacy alias that
 * several moments inherited (a split old group) resolves to the newest one,
 * so one old pin never pins every resulting moment.
 */
export function resolveMomentPublicIds<T extends AddressableMoment>(
  ids: string[],
  moments: T[],
): Map<string, T> {
  const byKey = new Map(moments.map((moment) => [`moment:${moment.momentKey}`, moment]));
  const resolved = new Map<string, T>();
  for (const id of ids) {
    const direct = byKey.get(id);
    if (direct) {
      resolved.set(id, direct);
      continue;
    }
    const holders = moments.filter((moment) => moment.legacyKeys.includes(id));
    // An id that was this moment's own key before audience partitioning wins
    // over moments that only list it as a related alias.
    const alias =
      holders.find((moment) => `moment:${moment.momentKey.replace(AUDIENCE_SUFFIX, '')}` === id) ??
      holders.sort(
        (a, b) => b.endedAt.getTime() - a.endedAt.getTime() || b.id.localeCompare(a.id),
      )[0];
    if (alias) resolved.set(id, alias);
  }
  return resolved;
}
