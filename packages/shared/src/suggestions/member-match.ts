export interface MemberIdentity {
  userId: string;
  name: string | null;
  email: string;
}

function memberRefKeys(value: string | null): string[] {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return [];
  const keys = [normalized];
  if (normalized.includes('@')) keys.push(normalized.split('@')[0] ?? '');
  for (const token of normalized.split(/\s+/)) {
    if (token.length >= 2) keys.push(token);
  }
  return keys.filter(Boolean);
}

/** Returns a matcher that names one member, or null when no member or several members fit. */
export function createMemberMatcher(
  members: readonly MemberIdentity[],
): (value: unknown) => string | null {
  const refs = new Map<string, Set<string>>();
  for (const member of members) {
    for (const key of [...memberRefKeys(member.name), ...memberRefKeys(member.email)]) {
      refs.set(key, (refs.get(key) ?? new Set<string>()).add(member.userId));
    }
  }
  return (value) => {
    if (typeof value !== 'string') return null;
    const wanted = value.trim().toLowerCase().replace(/^@/, '');
    if (!wanted) return null;
    const exact = refs.get(wanted);
    if (exact) return exact.size === 1 ? ([...exact][0] ?? null) : null;

    // A profile often holds only a first name. The email must confirm the rest of
    // the name, otherwise "Alex Stone" would be assigned to any member named Alex.
    const [first, ...rest] = wanted.split(/\s+/);
    if (!first || rest.length === 0) return null;
    const shortProfiles = members.filter((member) => {
      if (member.name?.trim().toLowerCase() !== first) return false;
      const parts = (member.email.toLowerCase().split('@')[0] ?? '').split(/[._+\-\d]+/);
      const surname = rest.join('');
      const joined = parts.join('');
      return (
        rest.every((token) => token.length >= 2 && parts.includes(token)) ||
        (surname.length >= 2 &&
          (joined === `${first}${surname}` || joined === `${first.charAt(0)}${surname}`))
      );
    });
    return shortProfiles.length === 1 ? (shortProfiles[0]?.userId ?? null) : null;
  };
}
