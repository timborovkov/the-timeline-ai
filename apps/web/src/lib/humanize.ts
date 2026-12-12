export function capitalizeLabel(value: string): string {
  return value.slice(0, 1).toUpperCase() + value.slice(1);
}

/** `taskCategory` / `due_at` / `follow-up` → `Task category` / `Due at` / `Follow up`. */
export function humanizeToken(value: string): string {
  const words = value
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim();
  return words ? capitalizeLabel(words) : value;
}
