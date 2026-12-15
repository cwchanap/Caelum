// Best-effort last-played-city preference. Browser convenience only: never
// gameplay state, never part of save records or the runtime.
import { sortCitySummaries } from "../persistence/citySaveStore";
import type { CitySummary } from "../persistence/citySaveStore";

const STORAGE_KEY = "caelum.lastPlayedCityId";

export function readLastPlayedCityId(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function writeLastPlayedCityId(cityId: string): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, cityId);
  } catch {
    // Storage unavailable (quota, privacy mode): the in-memory preference kept
    // by App still drives Continue for this session.
  }
}

// Continue target for the city library: a remaining last-played city wins,
// otherwise the newest city that is not marked failed this session. Returns
// null when every listed city failed to open.
export function continueCity(
  cities: readonly CitySummary[],
  lastPlayedId: string | null,
  failedIds: ReadonlySet<string>,
): CitySummary | null {
  const eligible = cities.filter((city) => !failedIds.has(city.id));
  if (eligible.length === 0) return null;
  const lastPlayed = eligible.find((city) => city.id === lastPlayedId);
  if (lastPlayed !== undefined) return lastPlayed;
  return sortCitySummaries(eligible)[0] ?? null;
}
