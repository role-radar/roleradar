import type { AtsAdapter, RawJob } from "../types.js";
import { fetchJson } from "./http.js";

interface LeverPosting {
  id: string;
  text: string;
  hostedUrl: string;
  createdAt?: number; // epoch ms
  workplaceType?: "remote" | "hybrid" | "onsite" | "unspecified";
  categories?: { location?: string; team?: string; department?: string; commitment?: string; allLocations?: string[] };
  descriptionPlain?: string;
  additionalPlain?: string;
  lists?: { text: string; content: string }[];
  salaryRange?: { min?: number; max?: number; currency?: string; interval?: string } | null;
}

export const lever: AtsAdapter = {
  type: "lever",
  boardUrl: (slug) => `https://jobs.lever.co/${slug}`,
  async fetchJobs(slug) {
    const data = await fetchJson<LeverPosting[]>(
      `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`,
    );
    return (Array.isArray(data) ? data : []).map((p): RawJob => {
      const lists = (p.lists ?? [])
        .map((l) => `${l.text}\n${l.content.replace(/<[^>]+>/g, "\n")}`)
        .join("\n");
      const description = [p.descriptionPlain, lists, p.additionalPlain].filter(Boolean).join("\n\n").trim() || null;
      const location = p.categories?.location?.trim() || p.categories?.allLocations?.join("; ") || null;
      const remote =
        p.workplaceType === "remote" ? true : p.workplaceType && p.workplaceType !== "unspecified" ? false : location ? /remote/i.test(location) : null;
      const s = p.salaryRange;
      const compensation = s && (s.min || s.max) ? `${s.currency ?? ""} ${s.min ?? "?"}–${s.max ?? "?"} ${s.interval ?? ""}`.trim() : null;
      return {
        externalId: p.id,
        title: p.text.trim(),
        location,
        remote,
        url: p.hostedUrl,
        description,
        postedAt: p.createdAt ? new Date(p.createdAt).toISOString() : null,
        department: p.categories?.team ?? p.categories?.department ?? null,
        compensation,
      };
    });
  },
};
