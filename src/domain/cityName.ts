/**
 * Normalized comparison key for city names: trimmed, whitespace runs
 * collapsed, lowercase. Display names keep their entered spelling.
 */
export function cityNameKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Inline-editor hint for a draft colliding with another city's name
 *  (cityNameKey equality, own city excluded); null when the draft is
 *  free. Callers pass no validator at all while the list is unknown. */
export function duplicateCityNameHint(
  draft: string,
  cities: ReadonlyArray<{ id: string; name: string }>,
  ownCityId: string,
): string | null {
  const key = cityNameKey(draft);
  const other = cities.find(
    (city) => city.id !== ownCityId && cityNameKey(city.name) === key,
  );
  return other === undefined
    ? null
    : `You already have a city called ${other.name}. Pick another name.`;
}
