/**
 * Normalized comparison key for city names: Unicode NFC, trimmed,
 * whitespace runs collapsed, lowercase. Display names keep their entered
 * spelling.
 */
export function cityNameKey(name: string): string {
  return name.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}

/** The one duplicate-city sentence, naming the existing city's stored
 *  spelling. Shared by the inline hints and the runtime's duplicateName
 *  rejection message so both surfaces never drift. */
export function duplicateCityNameMessage(existingName: string): string {
  return `You already have a city called ${existingName}. Pick another name.`;
}

/** The conflicting city for a name (cityNameKey equality, excludeId's own
 *  city excluded), or undefined when the name is free. The one duplicate
 *  lookup behind the runtime's rejection and the inline hints. */
export function findDuplicateCityName<T extends { id: string; name: string }>(
  name: string,
  cities: ReadonlyArray<T>,
  excludeId?: string,
): T | undefined {
  const key = cityNameKey(name);
  return cities.find(
    (city) => city.id !== excludeId && cityNameKey(city.name) === key,
  );
}

/** Inline-editor hint for a draft colliding with another city's name
 *  (cityNameKey equality, own city excluded); null when the draft is
 *  free. Callers pass no validator at all while the list is unknown. */
export function duplicateCityNameHint(
  draft: string,
  cities: ReadonlyArray<{ id: string; name: string }>,
  ownCityId?: string,
): string | null {
  const other = findDuplicateCityName(draft, cities, ownCityId);
  return other === undefined ? null : duplicateCityNameMessage(other.name);
}
