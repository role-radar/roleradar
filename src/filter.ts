import type { DescriptionRules, RawJob, Track } from "./types.js";

const cache = new Map<string, RegExp>();
function re(pattern: string): RegExp {
  let r = cache.get(pattern);
  if (!r) {
    r = new RegExp(pattern, "i");
    cache.set(pattern, r);
  }
  return r;
}

// --- U.S. location detection -------------------------------------------------
// ATS location strings come in many shapes: "Austin, TX", "US-CA-Menlo Park", "Chicago, Illinois",
// "San Francisco", "Toronto; New York", "Hybrid; Atlanta, GA". A posting counts as U.S. when any of its
// parts is U.S., so "Toronto; New York" passes and "Toronto, ON, CA" does not.

const STATE_CODES = "AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC";
// Case-sensitive: "Austin, TX", "Remote - CA", "Remote, US", "US-CA-Menlo Park", "Remote (US)".
const US_CODE = new RegExp(`(,\\s*|[Rr]emote\\s*[-–]\\s*)(${STATE_CODES}|US)\\b(?!\\s*,\\s*[A-Z]{2}\\b)|\\bUS-(${STATE_CODES})-|\\(US\\)`);
// "Georgia" and "Cambridge"-style names that also exist abroad are left out on purpose.
const US_NAME = new RegExp(
  "\\b(" +
    [
      "united states", "usa", "u\\.s\\.a?\\.?", "us remote", "remote\\s*[-–]?\\s*us", "us[- ]based", "north america", "amer",
      "alabama", "alaska", "arizona", "arkansas", "california", "colorado", "connecticut", "delaware", "florida", "hawaii",
      "idaho", "illinois", "indiana", "iowa", "kansas", "kentucky", "louisiana", "maine", "maryland", "massachusetts",
      "michigan", "minnesota", "mississippi", "missouri", "montana", "nebraska", "nevada", "new hampshire", "new jersey",
      "new mexico", "new york", "north carolina", "north dakota", "ohio", "oklahoma", "oregon", "pennsylvania",
      "rhode island", "south carolina", "south dakota", "tennessee", "texas", "utah", "vermont", "virginia", "washington",
      "west virginia", "wisconsin", "wyoming",
      "nyc", "san francisco", "sf office", "bay area", "silicon valley", "seattle", "bellevue", "chicago", "boston",
      "denver", "boulder", "atlanta", "austin", "dallas", "houston", "san antonio", "philadelphia", "pittsburgh",
      "los angeles", "san diego", "san jose", "palo alto", "mountain view", "sunnyvale", "menlo park", "redwood city",
      "foster city", "miami", "tampa", "orlando", "jacksonville", "phoenix", "portland", "minneapolis", "detroit",
      "raleigh", "charlotte", "nashville", "salt lake", "lehi", "mclean", "reston", "arlington", "baltimore",
      "columbus", "kansas city", "st\\.? louis", "indianapolis", "cincinnati", "cleveland", "madison", "brooklyn",
    ].join("|") +
    ")\\b",
  "i",
);
// "City, ON, CA" / "City, TN, IN": a region code followed by a non-U.S. country code.
const FOREIGN_SUFFIX = /,\s*[A-Z]{2},\s*(?!US\b)[A-Z]{2}\s*$/;

function locationParts(location: string): string[] {
  return location.split(/;|\||•|\s+or\s+|\s\/\s/i).map((p) => p.trim()).filter(Boolean);
}

/** True when the location names a U.S. place, and that part is not also a non-U.S. place per `geoExclude`. */
export function isUSLocation(location: string | null, geoExclude: string[] = []): boolean {
  if (!location) return false;
  return locationParts(location).some((part) => {
    if (FOREIGN_SUFFIX.test(part) || /\bnon[- ]?(us|usa|u\.s\.)\b/i.test(part)) return false; // "NOAM (Non USA)"
    if (!(US_CODE.test(part) || US_NAME.test(part))) return false;
    return !geoExclude.some((p) => re(p).test(part));
  });
}

// --- Citizenship / clearance requirement ---------------------------------------
// For a U.S. permanent resident (green card): roles that require U.S. citizenship or a security clearance are out,
// roles that ask for a "U.S. person" (export control, ITAR, FedRAMP) or accept a green card are in.

const CLEARANCE = /\b(ts\/sci|ts-sci|top secret|secret clearance|security clearance|dod (secret )?clearance|government (secret )?clearance|ci poly|full[- ]scope poly|with polygraph|tier [345] (security )?clearance|clearance)\b/i;
const CITIZEN = /\b(u\.?\s?s\.?|united states) citizen(s|ship)?\b/i;
const REQUIRED = /\b(required|requirement|requires?|must|mandatory|only|active|current|ability to obtain|able to obtain|eligib\w*|obtain and maintain|hold|possess)\b/i;
const GREEN_CARD_OK = /\b(green card|permanent resident|u\.?s\.? person|lawful permanent)\b/i;
const NOT_REQUIRED = /\b(not (a )?(required|requirement|needed|necessary)|(does not|doesn't|do not|don't|will not|won't) require|no (security )?clearance)\b/i;
const SOFT = /\b(plus|preferred|nice to have|bonus)\b/i;
const HARD = /\b(required|must|mandatory|hard requirement|minimum requirement)\b/i;
const EEO = /\b(regard(less)?|discriminat\w*|status)\b/i;

/** The sentence that makes a posting citizen-only or clearance-only, or null when there is none. */
export function citizenOnlyReason(description: string | null | undefined): string | null {
  if (!description) return null;
  // Split after "word." but not after "U.S." or "e.g.", so "U.S. citizen" stays in one piece.
  const sentences = description.split(/(?<=[a-z0-9)]{2}[.!?])\s+|\n+|•|\s[-–]\s/);
  for (const raw of sentences) {
    const s = raw.trim();
    if (!s || GREEN_CARD_OK.test(s) || NOT_REQUIRED.test(s) || EEO.test(s)) continue;
    if (CITIZEN.test(s) && (REQUIRED.test(s) || s.length < 40)) return s.slice(0, 200);
    if (CLEARANCE.test(s) && REQUIRED.test(s) && !(SOFT.test(s) && !HARD.test(s))) return s.slice(0, 200);
  }
  return null;
}

// --- Matching ------------------------------------------------------------------

export function locationPasses(job: Pick<RawJob, "location" | "remote">, track: Track): boolean {
  if (track.remoteOk && job.remote === true) return true;
  if (track.locations.length === 0) return true;
  if (!job.location) return job.remote !== false; // unknown location: let it through unless clearly on-site elsewhere
  if (isUSLocation(job.location, track.excludeRegex)) return true;
  const loc = job.location.toLowerCase();
  return track.locations.some((l) => {
    const needle = l.toLowerCase();
    // short tokens (US, NY) must match as whole words, longer ones as substrings
    return needle.length <= 3 ? new RegExp(`\\b${needle}\\b`).test(loc) : loc.includes(needle);
  });
}

type Matchable = Pick<RawJob, "title" | "location" | "remote"> & { description?: string | null };

/** Title alone fits a track (location and description not checked yet): worth fetching the posting's details. Skills tracks do not count. */
export function titleCandidate(job: Pick<RawJob, "title">, tracks: Track[]): boolean {
  return tracks.some((t) => t.mode !== "off" && !t.description && t.titleRegex.some((p) => re(p).test(job.title)) && !t.excludeRegex.some((p) => re(p).test(job.title)));
}

/** Worth a closer look: the title fits a track, or the description is already here and a skills track could match it. */
export function matchCandidate(job: Pick<RawJob, "title" | "description">, tracks: Track[]): boolean {
  return titleCandidate(job, tracks) || (!!job.description && tracks.some((t) => t.mode !== "off" && !!t.description));
}

/** Keyword groups of a skills track that the description hits, or null when it does not pass the track's rules. */
export function skillGroups(description: string | null | undefined, rules: DescriptionRules): string[] | null {
  if (!description) return null;
  const hit = Object.entries(rules.groups)
    .filter(([, patterns]) => patterns.some((p) => re(`\\b(?:${p})\\b`).test(description)))
    .map(([g]) => g);
  if (!rules.require.every((g) => hit.includes(g))) return null;
  return hit.length >= rules.minGroups ? hit : null;
}

/** Returns the tracks (not `off`) whose rules this job satisfies. */
export function matchTracks(job: Matchable, tracks: Track[]): Track[] {
  return tracks.filter((t) => {
    if (t.mode === "off") return false;
    if (!t.titleRegex.some((p) => re(p).test(job.title))) return false;
    // A posting open in the U.S. is not dropped because it also lists Toronto or London.
    const haystack = isUSLocation(job.location, t.excludeRegex) ? job.title : `${job.title} ${job.location ?? ""}`;
    if (t.excludeRegex.some((p) => re(p).test(haystack))) return false;
    if (t.description && !skillGroups(job.description, t.description)) return false;
    if (t.dropCitizenOnly && citizenOnlyReason(job.description)) return false;
    return locationPasses(job, t);
  });
}
