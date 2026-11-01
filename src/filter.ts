import type { RawJob, Track } from "./types.js";

const cache = new Map<string, RegExp>();
function re(pattern: string): RegExp {
  let r = cache.get(pattern);
  if (!r) {
    r = new RegExp(pattern, "i");
    cache.set(pattern, r);
  }
  return r;
}

export function locationPasses(job: Pick<RawJob, "location" | "remote">, track: Track): boolean {
  if (track.remoteOk && job.remote === true) return true;
  if (track.locations.length === 0) return true;
  if (!job.location) return job.remote !== false; // unknown location: let it through unless clearly on-site elsewhere
  const loc = job.location.toLowerCase();
  return track.locations.some((l) => {
    const needle = l.toLowerCase();
    // short tokens (US, NY) must match as whole words, longer ones as substrings
    return needle.length <= 3 ? new RegExp(`\\b${needle}\\b`).test(loc) : loc.includes(needle);
  });
}

/** Returns the tracks (not `off`) whose rules this job satisfies. */
export function matchTracks(job: Pick<RawJob, "title" | "location" | "remote">, tracks: Track[]): Track[] {
  const haystack = `${job.title} ${job.location ?? ""}`;
  return tracks.filter((t) => {
    if (t.mode === "off") return false;
    if (!t.titleRegex.some((p) => re(p).test(job.title))) return false;
    if (t.excludeRegex.some((p) => re(p).test(haystack))) return false;
    return locationPasses(job, t);
  });
}
