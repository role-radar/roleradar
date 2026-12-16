import type { AtsAdapter, RawJob } from "../types.js";
import { htmlToText } from "./html.js";
import { requestJson } from "./http.js";

/**
 * SmartRecruiters public Posting API (https://developers.smartrecruiters.com/docs/posting-api).
 * slug = company identifier, optionally with list filters: "ServiceNow" or "ServiceNow?country=us".
 * The list has no description; fetchDetails reads one posting.
 */
function parse(slug: string): { company: string; query: string } {
  const [company, query = ""] = slug.split("?");
  if (!company) throw new Error(`smartrecruiters slug must be a company id, got "${slug}"`);
  return { company, query };
}

const PAGE = 100;

interface SrLocation {
  city?: string;
  region?: string;
  country?: string;
  remote?: boolean;
  fullLocation?: string;
}

interface SrPosting {
  id: string;
  name: string;
  releasedDate?: string;
  location?: SrLocation;
  department?: { label?: string };
  company?: { identifier?: string }; // can differ from the board slug (Veolia: board VeoliaEnvironnementSA, postings under Veolia)
}

function locationText(l: SrLocation | undefined): string | null {
  if (!l) return null;
  const place = l.fullLocation?.trim() || [l.city, l.region, l.country?.toUpperCase()].filter(Boolean).join(", ");
  return [place, l.remote ? "Remote" : null].filter(Boolean).join("; ") || null;
}

export const smartrecruiters: AtsAdapter = {
  type: "smartrecruiters",
  boardUrl: (slug) => `https://jobs.smartrecruiters.com/${parse(slug).company}`,
  async fetchJobs(slug) {
    const { company, query } = parse(slug);
    const base = `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(company)}/postings`;
    const out: RawJob[] = [];
    for (let offset = 0; offset < 5000; offset += PAGE) {
      const page = await requestJson<{ totalFound?: number; content?: SrPosting[] }>(
        `${base}?limit=${PAGE}&offset=${offset}${query ? `&${query}` : ""}`,
      );
      const posts = page.content ?? [];
      for (const p of posts) {
        out.push({
          externalId: p.id,
          title: p.name.trim(),
          location: locationText(p.location),
          remote: p.location?.remote ?? null,
          url: `https://jobs.smartrecruiters.com/${p.company?.identifier || company}/${p.id}`,
          description: null,
          postedAt: p.releasedDate ?? null,
          department: p.department?.label ?? null,
          compensation: null,
        });
      }
      if (!posts.length || offset + PAGE >= (page.totalFound ?? 0)) break;
    }
    return out;
  },
  async fetchDetails(slug, job) {
    // The posting's own company identifier (from its URL) can differ from the board slug; the API answers 400 then.
    const company = new URL(job.url).pathname.split("/")[1] || parse(slug).company;
    const r = await requestJson<{ postingUrl?: string; jobAd?: { sections?: Record<string, { title?: string; text?: string }> } }>(
      `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(company)}/postings/${encodeURIComponent(job.externalId)}`,
    );
    const s = r.jobAd?.sections ?? {};
    const html = ["jobDescription", "qualifications", "additionalInformation"]
      .map((k) => s[k]?.text)
      .filter(Boolean)
      .join("\n");
    return { ...job, description: htmlToText(html) ?? job.description, url: r.postingUrl ?? job.url };
  },
};
