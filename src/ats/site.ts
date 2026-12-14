import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { ROOT } from "../config.js";
import type { AtsAdapter, RawJob } from "../types.js";
import { decodeEntities, htmlToText } from "./html.js";
import { fetchText, HttpError } from "./http.js";
import { renderHtml } from "./browser.js";

/**
 * Custom careers sites of large employers (no Greenhouse/Lever/Workday behind them).
 * slug = a profile name in config/sites.yaml; a new site is a few lines of YAML, not code.
 *
 * List: the profile's list page(s). Postings come from, in this order:
 *   1. `jsonAttr`: an HTML attribute holding one JSON object per card (Luxoft: data-job);
 *   2. JSON-LD JobPosting objects embedded in the list page;
 *   3. links matching `link`, with the anchor text (or the URL slug) as the title.
 * Details: the posting page's schema.org JobPosting JSON-LD (description, date, location, remote, salary).
 * Large sites mark it up for Google Jobs, so details need no per-site code. Called lazily for title matches.
 */

const ProfileSchema = z.object({
  list: z.string().url(), // "{page}" -> 1, 2, ...; "{offset}" -> 0, pageSize, 2*pageSize, ...; neither: one page
  pageSize: z.number().int().min(1).default(10), // step for "{offset}"
  maxPages: z.number().int().min(1).max(200).default(20),
  browser: z.boolean().default(false), // browser User-Agent (Avature sites ignore bot UAs)
  render: z.boolean().default(false), // headless Chromium for list and posting pages (sites behind a bot check)
  renderWaitFor: z.string().optional(), // text that appears once a rendered page has loaded
  link: z.string(), // regex for posting URLs (absolute or path); group 1, if any, is the posting id
  jsonAttr: z.string().optional(),
  jsonHtml: z.string().optional(), // the list URL answers JSON; this key holds the cards' HTML (Radancy: "results")
  cardLocation: z.string().optional(), // regex on a plain link card's inner HTML; group 1 is the location
  fields: z
    .object({
      title: z.string().default("title"),
      url: z.string().default("url"),
      location: z.array(z.string()).default(["location"]), // joined with ", ", duplicates dropped
      department: z.string().optional(),
    })
    .default({ title: "title", url: "url", location: ["location"] }),
  keepLocation: z.string().optional(), // regex on the list's location text; postings without one are kept
  defaultLocation: z.string().optional(), // single-country sites that name no place (Deloitte US): "United States"
});
type Profile = z.infer<typeof ProfileSchema>;

let cache: Record<string, Profile> | null = null;
export function siteProfiles(): Record<string, Profile> {
  if (cache) return cache;
  const f = resolve(ROOT, "config/sites.yaml");
  const raw = existsSync(f) ? ((parse(readFileSync(f, "utf8")) as { sites?: Record<string, unknown> })?.sites ?? {}) : {};
  cache = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, ProfileSchema.parse(v)]));
  return cache;
}

function profile(slug: string): Profile {
  const p = siteProfiles()[slug];
  if (!p) throw new Error(`site profile "${slug}" not found in config/sites.yaml`);
  return p;
}

const get = (o: Record<string, unknown>, path: string): string | undefined => {
  let v: unknown = o;
  for (const k of path.split(".")) v = v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined;
  return typeof v === "string" || typeof v === "number" ? String(v).trim() || undefined : undefined;
};

function joinPlaces(parts: (string | undefined)[]): string | null {
  const out: string[] = [];
  for (const p of parts) {
    if (!p) continue;
    if (out.some((o) => o.toLowerCase().includes(p.toLowerCase()))) continue; // "Remote United States" + "United States"
    out.push(p);
  }
  return out.join(", ") || null;
}

function titleFromUrl(url: string): string {
  const last = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "";
  return decodeURIComponent(last)
    .replace(/[-_]\d+$/, "")
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

// ---- schema.org JobPosting ----

interface Ld {
  "@type"?: string | string[];
  "@graph"?: Ld[];
  [k: string]: unknown;
}

export function jobPostings(html: string): Ld[] {
  const out: Ld[] = [];
  const visit = (n: unknown) => {
    if (Array.isArray(n)) return n.forEach(visit);
    if (!n || typeof n !== "object") return;
    const o = n as Ld;
    const t = o["@type"];
    if (t === "JobPosting" || (Array.isArray(t) && t.includes("JobPosting"))) out.push(o);
    if (o["@graph"]) visit(o["@graph"]);
    if (Array.isArray(o.itemListElement)) visit((o.itemListElement as Ld[]).map((e) => (e as Ld).item ?? e));
  };
  for (const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      visit(JSON.parse(m[1]));
    } catch {
      /* broken JSON-LD: ignore */
    }
  }
  return out;
}

const arr = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

function ldLocation(j: Ld): string | null {
  const places = arr(j.jobLocation as Ld | Ld[]).map((l) => {
    const a = (l?.address ?? {}) as Record<string, unknown>;
    const country = typeof a.addressCountry === "object" ? get(a.addressCountry as Record<string, unknown>, "name") : get(a, "addressCountry");
    return joinPlaces([get(a, "addressLocality"), get(a, "addressRegion"), country]);
  });
  const applicant = arr(j.applicantLocationRequirements as Ld | Ld[]).map((r) => get(r as Record<string, unknown>, "name"));
  const remote = j.jobLocationType === "TELECOMMUTE";
  const where = [...new Set([...places, ...applicant].filter(Boolean) as string[])].join("; ");
  return [remote ? `Remote${applicant.length ? ` (${applicant.filter(Boolean).join(", ")})` : ""}` : null, where || null].filter(Boolean).join("; ") || null;
}

export function ldSalary(j: Ld): string | null {
  const s = j.baseSalary as Record<string, unknown> | undefined;
  if (!s) return null;
  const v = (s.value ?? {}) as Record<string, unknown>;
  const lo = get(v, "minValue") ?? get(v, "value");
  const hi = get(v, "maxValue");
  if (!lo) return null;
  return `${get(s, "currency") ?? ""} ${lo}${hi && hi !== lo ? `–${hi}` : ""}${get(v, "unitText") ? ` per ${get(v, "unitText")!.toLowerCase()}` : ""}`.trim();
}

export function ldDate(j: Ld): string | null {
  const s = get(j, "datePosted");
  if (!s) return null;
  const d = new Date(/^\d{4}-\d{2}-\d{2} \d/.test(s) ? s.replace(" ", "T") + "Z" : s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// ---- adapter ----

function pageUrl(p: Profile, page: number): string {
  return p.list.replace("{page}", String(page)).replace("{offset}", String((page - 1) * p.pageSize));
}

function idOf(url: string, re: RegExp): string {
  const m = url.match(re);
  return m?.[1] ?? new URL(url).pathname.replace(/\/+$/, "");
}

function listJobs(html: string, pageUrl: string, p: Profile, linkRe: RegExp): RawJob[] {
  const abs = (u: string) => new URL(decodeEntities(u), pageUrl).toString();
  const jobs: RawJob[] = [];
  const blank = { description: null, postedAt: null, compensation: null, remote: null, department: null } as const;

  if (p.jsonAttr) {
    const re = new RegExp(`${p.jsonAttr}=(?:'([^']*)'|"([^"]*)")`, "g");
    for (const m of html.matchAll(re)) {
      let o: Record<string, unknown>;
      try {
        o = JSON.parse(decodeEntities(m[1] ?? m[2]));
      } catch {
        continue;
      }
      const u = get(o, p.fields.url);
      const title = get(o, p.fields.title);
      if (!u || !title) continue;
      const url = abs(u);
      const location = joinPlaces(p.fields.location.map((f) => get(o, f)));
      jobs.push({ ...blank, externalId: idOf(url, linkRe), title, url, location,
        remote: /\bremote\b|^anywhere$/i.test(location ?? "") ? true : null,
        department: p.fields.department ? (get(o, p.fields.department) ?? null) : null });
    }
    if (jobs.length) return jobs;
  }

  for (const j of jobPostings(html)) {
    const u = get(j, "url");
    const title = get(j, "title");
    if (!u || !title) continue;
    const url = abs(u);
    jobs.push({ ...blank, externalId: idOf(url, linkRe), title, url, location: ldLocation(j),
      remote: j.jobLocationType === "TELECOMMUTE" ? true : null, postedAt: ldDate(j), compensation: ldSalary(j),
      description: htmlToText(get(j, "description")) });
  }
  if (jobs.length) return jobs;

  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const url = abs(m[1]);
    if (!linkRe.test(url)) continue;
    const text = htmlToText(m[2])?.split("\n").find((l) => l.trim().length > 2);
    const loc = p.cardLocation ? m[2].match(new RegExp(p.cardLocation))?.[1] : undefined;
    jobs.push({ ...blank, externalId: idOf(url, linkRe), title: text?.trim() || titleFromUrl(url), url,
      location: loc ? decodeEntities(loc).trim() : null });
  }
  return jobs;
}

export const site: AtsAdapter = {
  type: "site",
  boardUrl: (slug) => pageUrl(profile(slug), 1),
  async fetchJobs(slug) {
    const p = profile(slug);
    const linkRe = new RegExp(p.link);
    const keep = p.keepLocation ? new RegExp(p.keepLocation, "i") : null;
    const seen = new Map<string, RawJob>();
    const pages = /\{(page|offset)\}/.test(p.list) ? p.maxPages : 1;
    for (let page = 1; page <= pages; page++) {
      const url = pageUrl(p, page);
      let html: string;
      try {
        html = p.render ? await renderHtml(url, { waitFor: p.renderWaitFor }) : await fetchText(url, { browser: p.browser });
        if (p.jsonHtml) html = String((JSON.parse(html) as Record<string, unknown>)[p.jsonHtml] ?? "");
      } catch (e) {
        if (page > 1 && e instanceof HttpError && e.status === 404) break; // past the last page
        throw e;
      }
      const found = listJobs(html, url, p, linkRe).map((j) => ({ ...j, location: j.location ?? p.defaultLocation ?? null }));
      let fresh = 0;
      for (const j of found) {
        if (seen.has(j.externalId)) continue; // cards are often rendered twice (desktop + mobile)
        fresh++;
        if (keep && j.location && !keep.test(j.location)) {
          seen.set(j.externalId, { ...j, title: "" }); // remember the id so the page counts, drop below
          continue;
        }
        seen.set(j.externalId, j);
      }
      if (!fresh) break; // empty page or the site ignores {page}
    }
    return [...seen.values()].filter((j) => j.title);
  },
  async fetchDetails(slug, job) {
    const p = siteProfiles()[slug];
    const html = p?.render ? await renderHtml(job.url, { waitFor: p.renderWaitFor }) : await fetchText(job.url, { browser: p?.browser });
    const j = jobPostings(html)[0];
    if (!j) return job;
    return {
      ...job,
      description: htmlToText(get(j, "description")) ?? job.description,
      postedAt: ldDate(j) ?? job.postedAt,
      location: job.location && job.location !== siteProfiles()[slug]?.defaultLocation ? job.location : (ldLocation(j) ?? job.location),
      remote: j.jobLocationType === "TELECOMMUTE" ? true : job.remote,
      compensation: ldSalary(j) ?? job.compensation,
    };
  },
};

/** A posting URL on one of the configured sites -> its profile. */
export function siteForUrl(url: URL): string | null {
  for (const [name, p] of Object.entries(siteProfiles())) {
    if (new URL(p.list).hostname === url.hostname) return name;
  }
  return null;
}
