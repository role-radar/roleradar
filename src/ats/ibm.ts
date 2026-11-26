import type { AtsAdapter, RawJob } from "../types.js";
import { renderHtml } from "./browser.js";
import { requestJson } from "./http.js";
import { htmlToText } from "./html.js";
import { jobPostings, ldDate, ldSalary } from "./site.js";

/**
 * IBM careers. The list comes from the public search API behind ibm.com/careers/search
 * (POST www-api.ibm.com/search/api/v2, appId "careers"), which answers plain requests.
 * Posting pages on careers.ibm.com sit behind a bot check, so details go through headless Chromium
 * (src/ats/browser.ts), only for title matches. The page has a JSON-LD JobPosting.
 *
 * slug = country as IBM names it ("United States"); "*" for all countries.
 * API fields: field_keyword_05 country, 19 city, 17 work arrangement (Remote/Hybrid/Onsite),
 * 08 career area, 18 experience level, field_text_01 job id, dcdate posting date.
 */
const API = "https://www-api.ibm.com/search/api/v2";
const PAGE = 100;

interface Hit {
  _source?: {
    title?: string;
    url?: string;
    description?: string;
    dcdate?: string;
    field_keyword_05?: string;
    field_keyword_08?: string;
    field_keyword_17?: string;
    field_keyword_18?: string;
    field_keyword_19?: string;
    field_text_01?: number | string;
  };
}

function body(country: string, from: number) {
  return {
    appId: "careers",
    scopes: ["careers2"],
    query: { bool: { must: [] } },
    post_filter: { bool: { must: country === "*" ? [] : [{ term: { field_keyword_05: country } }] } },
    size: PAGE,
    from,
    sort: [{ dcdate: "desc" }, { _id: "asc" }],
    lang: "zz",
    localeSelector: {},
    sm: { query: "", lang: "zz" },
    _source: ["title", "url", "description", "dcdate", "field_keyword_05", "field_keyword_08", "field_keyword_17", "field_keyword_18", "field_keyword_19", "field_text_01"],
  };
}

export const ibm: AtsAdapter = {
  type: "ibm",
  boardUrl: () => "https://www.ibm.com/careers/search",
  async fetchJobs(slug) {
    const country = slug.trim() || "United States";
    const out = new Map<string, RawJob>();
    for (let from = 0; from < 10_000; from += PAGE) {
      const r = await requestJson<{ hits?: { total?: { value?: number }; hits?: Hit[] } }>(API, { method: "POST", body: body(country, from) });
      const hits = r.hits?.hits ?? [];
      for (const h of hits) {
        const s = h._source ?? {};
        const id = String(s.field_text_01 ?? s.url?.match(/jobId=(\d+)/)?.[1] ?? "");
        if (!id || !s.title || out.has(id)) continue;
        const arrangement = s.field_keyword_17 ?? null;
        const city = s.field_keyword_19 && !/^(Multiple Cities|No City)$/i.test(s.field_keyword_19) ? s.field_keyword_19 : null;
        out.set(id, {
          externalId: id,
          title: s.title.trim(),
          location: [city, s.field_keyword_05, arrangement === "Remote" ? "Remote" : null].filter(Boolean).join(", ") || null,
          remote: arrangement === "Remote" ? true : arrangement ? false : null,
          url: `https://careers.ibm.com/en_US/careers/JobDetail?jobId=${id}`,
          description: null, // the API holds only the first ~300 characters; fetchDetails reads the page
          postedAt: s.dcdate ? new Date(s.dcdate + "T00:00:00Z").toISOString() : null,
          department: [s.field_keyword_08, s.field_keyword_18].filter(Boolean).join(" · ") || null,
          compensation: null,
        });
      }
      if (hits.length < PAGE || from + PAGE >= (r.hits?.total?.value ?? 0)) break;
    }
    return [...out.values()];
  },
  async fetchDetails(_slug, job) {
    const j = jobPostings(await renderHtml(job.url, { waitFor: "Introduction" }))[0];
    if (!j) return job;
    const desc = htmlToText(typeof j.description === "string" ? j.description : null);
    return { ...job, description: desc ?? job.description, postedAt: ldDate(j) ?? job.postedAt, compensation: ldSalary(j) ?? job.compensation };
  },
};
