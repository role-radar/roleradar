import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT, loadCompaniesFile } from "../config.js";
import { parseAtsUrl } from "../ats/index.js";
import type { AtsType } from "../types.js";

/**
 * Wide search, part 1: the list of company job boards outside config/companies.yaml.
 *
 * Third-party lists are read only to learn which companies have a board on Greenhouse, Ashby, Lever or
 * SmartRecruiters; the postings themselves are always read from the company's own board (`sweep`).
 * Kept in data/boards.json, which deploys never touch (rsync excludes data/).
 */

/** ATS types the sweep can read cheaply: one public JSON call per board. */
export const SWEEPABLE: AtsType[] = ["greenhouse", "ashby", "lever", "smartrecruiters"];

export interface Board {
  ats: AtsType;
  slug: string;
  name: string;
  sources: string[];
  firstFoundAt: string;
  lastCheckedAt: string | null;
  lastHitAt: string | null; // last time an open posting matched a track
  jobs: number | null; // open postings at the last check
  fails: number; // consecutive failed fetches
  dead: boolean; // the board is gone (404 twice in a row)
}

export interface BoardsFile {
  refreshedAt: string | null;
  boards: Record<string, Board>; // key: `${ats}:${slug lowercased}`
}

const FILE = resolve(ROOT, "data/boards.json");

export const boardKey = (ats: string, slug: string) => `${ats}:${slug.toLowerCase()}`;

export function loadBoards(): BoardsFile {
  return existsSync(FILE) ? (JSON.parse(readFileSync(FILE, "utf8")) as BoardsFile) : { refreshedAt: null, boards: {} };
}

export function saveBoards(b: BoardsFile): void {
  mkdirSync(resolve(FILE, ".."), { recursive: true });
  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(b));
  renameSync(tmp, FILE);
}

/** Boards already polled every 15 minutes from config/companies.yaml. */
export function hotBoardKeys(): Set<string> {
  return new Set(loadCompaniesFile().map((c) => boardKey(c.ats, c.slug)));
}

interface Found {
  ats: AtsType;
  slug: string;
  name: string | null;
  source: string;
}

const URL_RE = /https?:\/\/[^\s"'<>)\]]+/g;

function fromUrl(url: string, name: string | null, source: string): Found | null {
  const hit = parseAtsUrl(url.replace(/&#x2F;/g, "/").replace(/&amp;/g, "&"));
  if (!hit || !SWEEPABLE.includes(hit.ats)) return null;
  const slug = decodeURIComponent(hit.slug).trim();
  if (!/^[A-Za-z0-9._-]+$/.test(slug) || ["embed", "v1", "jobs", "job", "api"].includes(slug.toLowerCase())) return null;
  return { ats: hit.ats, slug, name, source };
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { "user-agent": "roleradar/0.1 (personal job-search tool)" } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return (await res.json()) as T;
}

/**
 * Public, free sources of company board links (checked 2026-12-14):
 * - SimplifyJobs listings (new-grad and internship repos): thousands of posting links, each naming its ATS board.
 * - datakit457/ats-company-slugs: a weekly-refreshed list of verified Greenhouse/Lever/Ashby slugs.
 * - Hacker News comments of the last 90 days that link a board (the monthly "Who is hiring" threads), via the Algolia API.
 * A failing source is reported and skipped; the others still count.
 */
export const SOURCES: { name: string; load: () => Promise<Found[]> }[] = [
  ...[
    ["simplify-newgrad", "https://raw.githubusercontent.com/SimplifyJobs/New-Grad-Positions/dev/.github/scripts/listings.json"],
    ["simplify-intern", "https://raw.githubusercontent.com/SimplifyJobs/Summer2026-Internships/dev/.github/scripts/listings.json"],
  ].map(([name, url]) => ({
    name,
    load: async () => {
      const rows = await getJson<{ url?: string; company_name?: string }[]>(url);
      return rows.flatMap((r) => (r.url ? [fromUrl(r.url, r.company_name ?? null, name)] : [])).filter((x): x is Found => !!x);
    },
  })),
  {
    name: "ats-company-slugs",
    load: async () => {
      const rows = await getJson<{ company: string; ats: string; slug: string; board_ok?: boolean }[]>(
        "https://raw.githubusercontent.com/datakit457/ats-company-slugs/main/data/boards.json",
      );
      return rows
        .filter((r) => r.board_ok !== false && SWEEPABLE.includes(r.ats as AtsType) && /^[A-Za-z0-9._-]+$/.test(r.slug))
        .map((r) => ({ ats: r.ats as AtsType, slug: r.slug, name: r.company, source: "ats-company-slugs" }));
    },
  },
  {
    name: "hn-who-is-hiring",
    load: async () => {
      const since = Math.floor(Date.now() / 1000) - 90 * 86400;
      const out: Found[] = [];
      for (const q of ["ashbyhq", "greenhouse", "lever.co", "smartrecruiters"]) {
        for (let page = 0; page < 10; page++) {
          const d = await getJson<{ hits: { comment_text?: string }[]; nbPages: number }>(
            `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(q)}&tags=comment&hitsPerPage=1000&page=${page}&numericFilters=created_at_i>${since}`,
          );
          for (const h of d.hits) {
            const text = (h.comment_text ?? "").replace(/&#x2F;/g, "/");
            for (const u of text.match(URL_RE) ?? []) {
              const f = fromUrl(u, null, "hn-who-is-hiring");
              if (f) out.push(f);
            }
          }
          if (page >= d.nbPages - 1) break;
        }
      }
      return out;
    },
  },
];

function prettyName(slug: string): string {
  return slug.replace(/[-_.]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export interface DiscoverResult {
  sources: { name: string; found: number; error?: string }[];
  added: number;
  total: number;
}

/** Pull every source, add boards not seen before (and not on the hot list). Existing boards keep their history. */
export async function discover(opts: { dry?: boolean; log?: (m: string) => void } = {}): Promise<DiscoverResult> {
  const log = opts.log ?? (() => {});
  const file = loadBoards();
  const hot = hotBoardKeys();
  const now = new Date().toISOString();
  const result: DiscoverResult = { sources: [], added: 0, total: 0 };
  for (const s of SOURCES) {
    let found: Found[] = [];
    try {
      found = await s.load();
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      result.sources.push({ name: s.name, found: 0, error });
      log(`✗ ${s.name}: ${error}`);
      continue;
    }
    const unique = new Set(found.map((f) => boardKey(f.ats, f.slug)));
    result.sources.push({ name: s.name, found: unique.size });
    log(`✓ ${s.name}: ${unique.size} boards`);
    for (const f of found) {
      const key = boardKey(f.ats, f.slug);
      if (hot.has(key)) continue;
      const b = file.boards[key];
      if (b) {
        if (!b.sources.includes(f.source)) b.sources.push(f.source);
        if (f.name && b.name === prettyName(b.slug)) b.name = f.name;
        continue;
      }
      file.boards[key] = {
        ats: f.ats, slug: f.slug, name: f.name?.trim() || prettyName(f.slug), sources: [f.source],
        firstFoundAt: now, lastCheckedAt: null, lastHitAt: null, jobs: null, fails: 0, dead: false,
      };
      result.added++;
    }
  }
  // A board moved to companies.yaml since: the 15-minute poll owns it now.
  for (const key of Object.keys(file.boards)) if (hot.has(key)) delete file.boards[key];
  result.total = Object.keys(file.boards).length;
  if (result.sources.some((s) => !s.error)) file.refreshedAt = now;
  if (!opts.dry) saveBoards(file);
  return result;
}
