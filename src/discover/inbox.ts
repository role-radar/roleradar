import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT } from "../config.js";
import type { AtsType, RawJob } from "../types.js";

/**
 * Hand-off from the sweep to the poll: scored postings that pass their track's threshold, found on boards
 * outside companies.yaml. The poll is the only writer of state.json besides the bot, so the sweep never
 * touches it; each poll cycle takes a few items from here, stores them and sends the alerts.
 */
export interface InboxItem {
  company: { name: string; ats: AtsType; slug: string };
  job: RawJob;
  trackKey: string;
  score: number;
  fit: string[];
  gaps: string[];
  skills: string[] | null; // keyword groups, for skills-track matches
  foundAt: string;
}

const FILE = resolve(ROOT, "data/sweep-inbox.json");
const LOCK = `${FILE}.lock`;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function withLock<T>(fn: (items: InboxItem[]) => { items: InboxItem[]; out: T }): T {
  mkdirSync(resolve(FILE, ".."), { recursive: true });
  for (let i = 0; ; i++) {
    try {
      mkdirSync(LOCK);
      break;
    } catch {
      try { if (Date.now() - statSync(LOCK).mtimeMs > 30_000) rmdirSync(LOCK); } catch { /* gone already */ }
      if (i > 200) throw new Error("sweep inbox: lock busy");
      sleepSync(50);
    }
  }
  try {
    const items = existsSync(FILE) ? (JSON.parse(readFileSync(FILE, "utf8")) as InboxItem[]) : [];
    const r = fn(items);
    const tmp = `${FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify(r.items));
    renameSync(tmp, FILE);
    return r.out;
  } finally {
    rmdirSync(LOCK);
  }
}

export function pushInbox(add: InboxItem[]): void {
  if (!add.length) return;
  withLock((items) => {
    const have = new Set(items.map((x) => `${x.company.ats}:${x.company.slug}:${x.job.externalId}`));
    return { items: [...items, ...add.filter((x) => !have.has(`${x.company.ats}:${x.company.slug}:${x.job.externalId}`))], out: undefined };
  });
}

/** Take the `n` best items (highest score, then newest), leaving the rest for the next cycle. */
export function takeInbox(n: number): InboxItem[] {
  if (!existsSync(FILE)) return [];
  return withLock((items) => {
    const sorted = [...items].sort((a, b) => b.score - a.score || (b.job.postedAt ?? "").localeCompare(a.job.postedAt ?? ""));
    return { items: sorted.slice(n), out: sorted.slice(0, n) };
  });
}

export function inboxSize(): number {
  return existsSync(FILE) ? (JSON.parse(readFileSync(FILE, "utf8")) as InboxItem[]).length : 0;
}
