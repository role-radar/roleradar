import type { AtsAdapter, RawJob } from "../types.js";
import { fetchText } from "./http.js";
import { htmlToText } from "./html.js";
import { jobPostings, ldDate, ldSalary } from "./site.js";

/**
 * Deel ATS job boards (jobs.deel.com/<slug>), e.g. Klarna (added 2026-12-14).
 * The board is a Next.js page: the postings sit in the React flight data (self.__next_f.push chunks) as
 * "jobPostings":[{id,title,createdAt,job:{workArrangementEnum,jobLocations,currentCompensation,jobDepartments}}].
 * The list has no description; the posting page carries a schema.org JobPosting JSON-LD (fetchDetails).
 */

interface DeelPosting {
  id: string;
  title: string;
  createdAt?: string;
  job?: {
    workArrangementEnum?: "ON_SITE" | "HYBRID" | "REMOTE" | null;
    jobLocations?: { location?: { name?: string; country?: { name?: string } } }[];
    currentCompensation?: { currencyIsoCode?: string; minAmount?: number; maxAmount?: number; periodSlug?: string } | null;
    jobDepartments?: { department?: { name?: string } }[];
  };
}

/** The "jobPostings" array out of the page's flight data. */
export function deelPostings(html: string): DeelPosting[] {
  const chunks = [...html.matchAll(/self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g)].map((m) => {
    try {
      return JSON.parse(`"${m[1]}"`) as string;
    } catch {
      return "";
    }
  });
  const s = chunks.join("");
  const key = '"jobPostings":[';
  const at = s.indexOf(key);
  if (at < 0) return [];
  const start = at + key.length - 1;
  let depth = 0;
  let inStr = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (c === "\\") i++;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(s.slice(start, i + 1)) as DeelPosting[];
        } catch {
          return [];
        }
      }
    }
  }
  return [];
}

export const deel: AtsAdapter = {
  type: "deel",
  boardUrl: (slug) => `https://jobs.deel.com/${slug}`,
  async fetchJobs(slug) {
    const html = await fetchText(`https://jobs.deel.com/${encodeURIComponent(slug)}`, { browser: true });
    return deelPostings(html).map((p): RawJob => {
      const places = (p.job?.jobLocations ?? [])
        .map((l) => [l.location?.name, l.location?.country?.name].filter(Boolean).join(", "))
        .filter(Boolean);
      const arrangement = p.job?.workArrangementEnum ?? null;
      const c = p.job?.currentCompensation;
      const compensation =
        c && (c.minAmount || c.maxAmount)
          ? `${c.currencyIsoCode ?? ""} ${c.minAmount ?? "?"}–${c.maxAmount ?? "?"} ${c.periodSlug ?? ""}`.trim()
          : null;
      return {
        externalId: p.id,
        title: p.title.trim(),
        location: [arrangement === "REMOTE" ? "Remote" : null, places.join("; ") || null].filter(Boolean).join("; ") || null,
        remote: arrangement === "REMOTE" ? true : arrangement ? false : null,
        url: `https://jobs.deel.com/${slug}/job-details/${p.id}/overview`,
        description: null,
        postedAt: p.createdAt ?? null,
        department: p.job?.jobDepartments?.[0]?.department?.name ?? null,
        compensation,
      };
    });
  },
  async fetchDetails(_slug, job) {
    const j = jobPostings(await fetchText(job.url, { browser: true }))[0];
    if (!j) return job;
    return {
      ...job,
      description: htmlToText(typeof j.description === "string" ? j.description : null) ?? job.description,
      postedAt: ldDate(j) ?? job.postedAt,
      compensation: job.compensation ?? ldSalary(j),
    };
  },
};
