import { adapters, parseAtsUrl } from "./ats/index.js";
import type { AtsType } from "./types.js";

export interface ProbeHit {
  ats: AtsType;
  slug: string;
  jobs: number;
}

/** Slug candidates from a company name: "Paperless Parts" -> paperlessparts, paperless-parts, paperless_parts, paperless */
export function slugCandidates(name: string): string[] {
  const base = name
    .toLowerCase()
    .replace(/\b(inc|llc|ltd|corp|corporation|co|company|technologies|technology|software|labs|group|holdings)\b\.?/g, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .trim();
  const words = base.split(/\s+/).filter(Boolean);
  const out = new Set<string>([words.join(""), words.join("-"), words.join("_"), words[0] ?? ""]);
  out.delete("");
  return [...out];
}

/** Find the ATS board for a company by URL (exact) or by name (tries slug candidates on every adapter). */
export async function probe(input: string): Promise<ProbeHit[]> {
  const fromUrl = parseAtsUrl(input);
  if (fromUrl) {
    const jobs = await adapters[fromUrl.ats].fetchJobs(fromUrl.slug).catch(() => null);
    return jobs ? [{ ...fromUrl, jobs: jobs.length }] : [];
  }
  const hits: ProbeHit[] = [];
  const tries = slugCandidates(input).flatMap((slug) => (Object.keys(adapters) as AtsType[]).map((ats) => ({ ats, slug })));
  await Promise.all(
    tries.map(async ({ ats, slug }) => {
      const jobs = await adapters[ats].fetchJobs(slug).catch(() => null);
      if (jobs && jobs.length) hits.push({ ats, slug, jobs: jobs.length });
    }),
  );
  return hits.sort((a, b) => b.jobs - a.jobs);
}
