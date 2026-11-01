import type { AtsAdapter, RawJob } from "../types.js";
import { fetchJson } from "./http.js";

interface AshbyJob {
  id: string;
  title: string;
  location?: string;
  secondaryLocations?: { location: string }[];
  department?: string;
  team?: string;
  isRemote?: boolean;
  isListed?: boolean;
  publishedAt?: string;
  employmentType?: string;
  descriptionPlain?: string;
  jobUrl: string;
  compensation?: { compensationTierSummary?: string; scrapeableCompensationSalarySummary?: string } | null;
}

export const ashby: AtsAdapter = {
  type: "ashby",
  boardUrl: (slug) => `https://jobs.ashbyhq.com/${slug}`,
  async fetchJobs(slug) {
    const data = await fetchJson<{ jobs: AshbyJob[] }>(
      `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}?includeCompensation=true`,
    );
    return (data.jobs ?? [])
      .filter((j) => j.isListed !== false)
      .map((j): RawJob => {
        const locs = [j.location, ...(j.secondaryLocations ?? []).map((l) => l.location)].filter(Boolean) as string[];
        const location = locs.length ? locs.join("; ") : null;
        return {
          externalId: j.id,
          title: j.title.trim(),
          location,
          remote: typeof j.isRemote === "boolean" ? j.isRemote : location ? /remote/i.test(location) : null,
          url: j.jobUrl,
          description: j.descriptionPlain?.trim() || null,
          postedAt: j.publishedAt ?? null,
          department: j.department ?? j.team ?? null,
          compensation: j.compensation?.scrapeableCompensationSalarySummary ?? j.compensation?.compensationTierSummary ?? null,
        };
      });
  },
};
