import type { AtsAdapter, AtsType } from "../types.js";
import { greenhouse } from "./greenhouse.js";
import { lever } from "./lever.js";
import { ashby } from "./ashby.js";

export const adapters: Record<AtsType, AtsAdapter> = { greenhouse, lever, ashby };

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
  return null;
}
