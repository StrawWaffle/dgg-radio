/**
 * The countries YouTube names for a video, as `videos.list` gives them: only
 * `allowed` (plays nowhere else), only `blocked` (plays everywhere else), or
 * neither (plays everywhere). Country codes are ISO 3166-1 alpha-2.
 */
export interface RegionLists {
  allowed?: string[];
  blocked?: string[];
}

/** Null when YouTube named no countries, and for SoundCloud, which has none. */
export type RegionRestriction = RegionLists | null;

export function availableInCountry(restriction: RegionRestriction, country: string): boolean {
  const code = country.toUpperCase();
  if (restriction?.blocked?.some((entry) => entry.toUpperCase() === code)) return false;
  if (restriction?.allowed && !restriction.allowed.some((entry) => entry.toUpperCase() === code)) return false;
  return true;
}

/** Whether YouTube restricts the video anywhere at all. */
export function restrictedAnywhere(restriction: RegionRestriction): boolean {
  return Boolean(restriction?.allowed || restriction?.blocked?.length);
}
