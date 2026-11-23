import type { AtsAdapter, RawJob } from "../types.js";
import { htmlToText } from "./html.js";
import { fetchJson } from "./http.js";

interface GhJob {
  id: number;
  title: string;
  absolute_url: string;
  updated_at?: string;
  first_published?: string | null;
  location?: { name?: string } | null;
  content?: string;
  departments?: { name: string }[];
  offices?: { name: string }[];
  metadata?: { name: string; value: unknown }[] | null;
}

export const greenhouse: AtsAdapter = {
  type: "greenhouse",
  boardUrl: (slug) => `https://job-boards.greenhouse.io/${slug}`,
  async fetchJobs(slug) {
    const data = await fetchJson<{ jobs: GhJob[] }>(
      `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`,
    );
    return (data.jobs ?? []).map((j): RawJob => {
      // location.name is often generic ("Hybrid", "Distributed"); the cities live in `offices`.
      const parts = [j.location?.name?.trim(), ...(j.offices ?? []).map((o) => o.name?.trim())].filter((x): x is string => !!x);
      const location = [...new Set(parts)].join("; ") || null;
      return {
        externalId: String(j.id),
        title: j.title.trim(),
        location,
        remote: location ? /remote/i.test(location) : null,
        url: j.absolute_url,
        description: htmlToText(j.content),
        postedAt: j.first_published ?? j.updated_at ?? null,
        department: j.departments?.[0]?.name ?? null,
        compensation: null,
      };
    });
  },
};
