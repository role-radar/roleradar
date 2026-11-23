import type { AtsAdapter, RawJob } from "../types.js";
import { htmlToText } from "./html.js";
import { requestJson, sleep } from "./http.js";

/**
 * Workday career sites ("cxs" JSON behind *.myworkdayjobs.com and *.myworkdaysite.com). No auth, but bursts
 * get HTTP 429, so pages and details are fetched one at a time with a pause.
 *
 * slug = "<host>/<tenant>/<site>", taken from the company's careers link, e.g.
 *   "alkami.wd12.myworkdayjobs.com/alkami/Alkami"   (https://alkami.wd12.myworkdayjobs.com/Alkami)
 *   "wd5.myworkdaysite.com/guidewire/external"      (https://wd5.myworkdaysite.com/recruiting/guidewire/external)
 */
function parse(slug: string): { api: string; web: string } {
  const [host, tenant, site] = slug.split("/");
  if (!host || !tenant || !site) throw new Error(`workday slug must be host/tenant/site, got "${slug}"`);
  return {
    api: `https://${host}/wday/cxs/${tenant}/${site}`,
    web: host.includes("myworkdaysite") ? `https://${host}/recruiting/${tenant}/${site}` : `https://${host}/${site}`,
  };
}

const PAGE = 20; // Workday caps the page size at 20
const PAUSE_MS = 1200;

/** "Posted Today" | "Posted Yesterday" | "Posted 3 Days Ago" | "Posted 30+ Days Ago" -> approximate ISO date. */
function postedFrom(text: string | undefined): string | null {
  if (!text) return null;
  const d = new Date();
  if (/today/i.test(text)) return d.toISOString();
  if (/yesterday/i.test(text)) d.setUTCDate(d.getUTCDate() - 1);
  else {
    const m = text.match(/(\d+)\+?\s+days?/i);
    if (!m) return null;
    d.setUTCDate(d.getUTCDate() - Number(m[1]));
  }
  return d.toISOString();
}

interface WdPosting {
  title: string;
  externalPath: string;
  locationsText?: string;
  postedOn?: string;
}

interface WdInfo {
  jobDescription?: string;
  location?: string;
  additionalLocations?: string[];
  country?: { descriptor?: string };
  startDate?: string;
  externalUrl?: string;
}

export const workday: AtsAdapter = {
  type: "workday",
  boardUrl: (slug) => parse(slug).web,
  async fetchJobs(slug) {
    const { api, web } = parse(slug);
    const out: RawJob[] = [];
    let total = 0;
    for (let offset = 0; offset < 2000; offset += PAGE) {
      if (offset) await sleep(PAUSE_MS);
      const page = await requestJson<{ total?: number; jobPostings?: WdPosting[] }>(`${api}/jobs`, {
        method: "POST",
        body: { appliedFacets: {}, limit: PAGE, offset, searchText: "" },
      });
      if (offset === 0) total = page.total ?? 0; // later pages may report total 0
      const posts = page.jobPostings ?? [];
      for (const p of posts) {
        // "3 Locations" stays as is until fetchDetails replaces it with the real list.
        const location = p.locationsText?.trim() || null;
        out.push({
          externalId: p.externalPath,
          title: p.title.trim(),
          location,
          remote: location ? /remote/i.test(location) : null,
          url: `${web}${p.externalPath}`,
          description: null,
          postedAt: postedFrom(p.postedOn),
          department: null,
          compensation: null,
        });
      }
      if (!posts.length || offset + PAGE >= total) break;
    }
    return out;
  },
  async fetchDetails(slug, job) {
    const { api } = parse(slug);
    await sleep(PAUSE_MS);
    const r = await requestJson<{ jobPostingInfo?: WdInfo }>(`${api}${job.externalId}`);
    const i = r.jobPostingInfo ?? {};
    const places = [i.location, ...(i.additionalLocations ?? [])].filter((x): x is string => !!x?.trim());
    const country = i.country?.descriptor;
    if (country && !places.some((p) => p.includes(country))) places.push(country);
    const location = places.length ? [...new Set(places)].join("; ") : job.location;
    return {
      ...job,
      location,
      remote: location ? /remote|home office/i.test(location) : job.remote,
      description: htmlToText(i.jobDescription) ?? job.description,
      postedAt: i.startDate ? new Date(i.startDate).toISOString() : job.postedAt,
      url: i.externalUrl ?? job.url,
    };
  },
};
