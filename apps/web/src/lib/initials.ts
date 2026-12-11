/**
 * Compute up-to-two-letter initials for an avatar monogram.
 *
 * Handles the inputs we render avatars for:
 *   1. Plain names: "Taylor Bennett" → "TB"
 *   2. Single-word names: "System" / "Acme" → "S" / "A"
 *   3. Email-tagged labels: "Taylor <taylor@example.com>" → "T" (the address suffix is
 *      stripped first so we monogram on the human name, not the URL)
 *   4. Bare emails: "taylor@example.com" → "T" (local part initial)
 *
 * Returns "?" for empty / whitespace input so the avatar slot is never blank.
 */
export function initials(label: string): string {
  // Strip a trailing "<email>" so we monogram on the name (or local-part).
  const stripped = label.replace(/\s*<[^>]*>\s*$/, '').trim();
  const base = stripped.length > 0 ? stripped : label.trim();
  if (base.length === 0) return '?';
  const parts = base.split(/\s+/).slice(0, 2);
  const out = parts
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('')
    .trim();
  return out || '?';
}
