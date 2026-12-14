import type { AtsAdapter, AtsType } from "../types.js";
import { greenhouse } from "./greenhouse.js";
import { lever } from "./lever.js";
import { deel } from "./deel.js";
import { ashby } from "./ashby.js";
import { workday } from "./workday.js";
import { smartrecruiters } from "./smartrecruiters.js";
import { site, siteForUrl } from "./site.js";
import { ibm } from "./ibm.js";

export const adapters: Record<AtsType, AtsAdapter> = { greenhouse, lever, ashby, workday, smartrecruiters, site, ibm, deel };

/** Boards whose slug can be guessed from a company name (`probe`). Workday needs host/tenant/site from the careers page. */
export const GUESSABLE: AtsType[] = ["greenhouse", "lever", "ashby", "smartrecruiters"];

export function getAdapter(type: string): AtsAdapter {
  const a = adapters[type as AtsType];
  if (!a) throw new Error(`Unknown ATS type: ${type}`);
  return a;
}

/** Recognise an ATS board from any posting/board URL. Returns null when unknown. */
export function parseAtsUrl(url: string): { ats: AtsType; slug: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split("/").filter(Boolean);
  if (host === "boards.greenhouse.io" || host === "job-boards.greenhouse.io" || host === "boards-api.greenhouse.io") {
    // /{slug}/jobs/123 | /v1/boards/{slug}/jobs | /embed/job_board?for={slug}
    const forParam = u.searchParams.get("for");
    if (forParam) return { ats: "greenhouse", slug: forParam };
    const i = parts[0] === "v1" ? 2 : 0;
    return parts[i] ? { ats: "greenhouse", slug: parts[i] } : null;
  }
  if (host === "jobs.lever.co" || host === "api.lever.co") {
    const i = parts[0] === "v0" ? 2 : 0;
    return parts[i] ? { ats: "lever", slug: parts[i] } : null;
  }
  if (host === "jobs.ashbyhq.com" || host === "api.ashbyhq.com") {
    const i = parts[0] === "posting-api" ? 2 : 0;
    return parts[i] ? { ats: "ashby", slug: parts[i] } : null;
  }
  if (host.endsWith(".myworkdayjobs.com")) {
    // /{site}/job/... or /{locale}/{site}/job/... ; the tenant is the first label of the host
    const rest = /^[a-z]{2}-[A-Z]{2}$/.test(parts[0] ?? "") ? parts.slice(1) : parts;
    return rest[0] && rest[0] !== "wday" ? { ats: "workday", slug: `${host}/${host.split(".")[0]}/${rest[0]}` } : null;
  }
  if (host.endsWith(".myworkdaysite.com")) {
    // /recruiting/{tenant}/{site}/job/... (optionally after a locale)
    const i = parts.indexOf("recruiting");
    return i >= 0 && parts[i + 1] && parts[i + 2] ? { ats: "workday", slug: `${host}/${parts[i + 1]}/${parts[i + 2]}` } : null;
  }
  if (host === "jobs.smartrecruiters.com" || host === "careers.smartrecruiters.com") {
    return parts[0] ? { ats: "smartrecruiters", slug: parts[0] } : null;
  }
  if (host === "jobs.deel.com") return parts[0] ? { ats: "deel", slug: parts[0] } : null;
  if (host === "careers.ibm.com" || (host === "www.ibm.com" && u.pathname.startsWith("/careers"))) return { ats: "ibm", slug: "United States" };
  const profile = siteForUrl(u);
  if (profile) return { ats: "site", slug: profile };
  return null;
}
