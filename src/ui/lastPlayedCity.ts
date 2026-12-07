// Best-effort last-played-city preference. Browser convenience only: never
// gameplay state, never part of save records or the runtime.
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
