/**
 * Normalized comparison key for city names: trimmed, whitespace runs
 * collapsed, lowercase. Display names keep their entered spelling.
 */
export function cityNameKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}
