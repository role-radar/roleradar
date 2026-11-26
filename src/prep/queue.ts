import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { ROOT } from "../config.js";

/**
 * Application-package queue. The Telegram bot enqueues ("📦 Prepare" button or /prep <url>); a worker on the
 * user's laptop claims items over ssh, builds the package locally and reports back. Kept in its own small
 * file, not in state.json: the poll cycle rewrites state.json from a snapshot and could drop a request made
 * while it runs. Writers (bot, ssh CLI calls) take a short directory lock around read-modify-write.
 */
export type PrepStatus = "queued" | "running" | "ready" | "failed";

export interface PrepResult {
  company: string | null;
  role: string | null;
  applicationId: string;
  verdict: "pursue" | "hold" | "skip";
  summary: string; // one line, shown in Telegram
  questions: string[]; // open questions for the user, shown in Telegram
  folder: string; // where the package lives on the worker machine
}

export interface PrepItem {
  id: string;
  matchId: string | null;
  url: string;
  requestedAt: string;
  status: PrepStatus;
  attempts: number;
  claimedAt: string | null;
  finishedAt: string | null;
  telegramMessageId: number | null; // the alert the request came from, for replies and button updates
  result: PrepResult | null;
  error: string | null;
}

const FILE = resolve(ROOT, "data/prep-queue.json");
const LOCK = `${FILE}.lock`;
const KEEP_FINISHED = 200;
export const MAX_ATTEMPTS = 3;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function withLock<T>(fn: (items: PrepItem[]) => T): T {
  mkdirSync(resolve(FILE, ".."), { recursive: true });
  for (let i = 0; ; i++) {
    try {
      mkdirSync(LOCK);
      break;
    } catch {
      // A lock older than 30 s belongs to a process that died mid-write.
      try { if (Date.now() - statSync(LOCK).mtimeMs > 30_000) rmdirSync(LOCK); } catch { /* gone already */ }
      if (i > 100) throw new Error("prep queue: lock busy");
      sleepSync(50);
    }
  }
  try {
    const items = existsSync(FILE) ? (JSON.parse(readFileSync(FILE, "utf8")) as PrepItem[]) : [];
    const out = fn(items);
    const finished = items.filter((x) => x.status === "ready" || x.status === "failed");
    const drop = new Set(finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED)).map((x) => x.id));
    const tmp = `${FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify(items.filter((x) => !drop.has(x.id)), null, 1));
    renameSync(tmp, FILE);
    return out;
  } finally {
    rmdirSync(LOCK);
  }
}

export function listPrep(): PrepItem[] {
  return existsSync(FILE) ? (JSON.parse(readFileSync(FILE, "utf8")) as PrepItem[]) : [];
}

/** Queue a posting. An open request for the same match or URL is returned instead of a duplicate. */
export function enqueuePrep(req: { matchId: string | null; url: string; telegramMessageId?: number | null }): { item: PrepItem; existing: boolean } {
  return withLock((items) => {
    const open = items.find(
      (x) => (x.status === "queued" || x.status === "running") && ((req.matchId && x.matchId === req.matchId) || x.url === req.url),
    );
    if (open) return { item: open, existing: true };
    const item: PrepItem = {
      id: randomUUID().slice(0, 8),
      matchId: req.matchId,
      url: req.url,
      requestedAt: new Date().toISOString(),
      status: "queued",
      attempts: 0,
      claimedAt: null,
      finishedAt: null,
      telegramMessageId: req.telegramMessageId ?? null,
      result: null,
      error: null,
    };
    items.push(item);
    return { item, existing: false };
  });
}

/**
 * Hand the oldest waiting item to a worker. A "running" item whose lease ran out (the worker was shut down,
 * not just asleep: a sleeping worker resumes and reports back on its own) is handed out again.
 */
export function claimPrep(leaseMs: number): PrepItem | null {
  return withLock((items) => {
    const now = Date.now();
    const item = items.find(
      (x) =>
        (x.status === "queued" || (x.status === "running" && x.claimedAt && now - Date.parse(x.claimedAt) > leaseMs)) &&
        x.attempts < MAX_ATTEMPTS,
    );
    if (!item) return null;
    Object.assign(item, { status: "running", claimedAt: new Date(now).toISOString(), attempts: item.attempts + 1 });
    return { ...item };
  });
}

export function finishPrep(id: string, result: PrepResult): PrepItem {
  return withLock((items) => {
    const item = items.find((x) => x.id === id);
    if (!item) throw new Error(`prep item ${id} not found`);
    Object.assign(item, { status: "ready", finishedAt: new Date().toISOString(), result, error: null });
    return { ...item };
  });
}

/** Record a failed attempt: back to the queue, or "failed" once MAX_ATTEMPTS is reached. */
export function failPrep(id: string, error: string): PrepItem {
  return withLock((items) => {
    const item = items.find((x) => x.id === id);
    if (!item) throw new Error(`prep item ${id} not found`);
    const final = item.attempts >= MAX_ATTEMPTS;
    Object.assign(item, {
      status: final ? "failed" : "queued",
      claimedAt: null,
      finishedAt: final ? new Date().toISOString() : null,
      error: error.slice(0, 500),
    });
    return { ...item };
  });
}

/**
 * Give a claimed item back without spending an attempt: the worker could not run at all
 * (Claude usage limit reached), which says nothing about the posting.
 */
export function releasePrep(id: string): PrepItem {
  return withLock((items) => {
    const item = items.find((x) => x.id === id);
    if (!item) throw new Error(`prep item ${id} not found`);
    Object.assign(item, { status: "queued", claimedAt: null, attempts: Math.max(0, item.attempts - 1) });
    return { ...item };
  });
}

/** Put a failed item back in the queue with a fresh attempt budget (/prep retry). */
export function retryPrep(id: string): PrepItem | null {
  return withLock((items) => {
    const item = items.find((x) => x.id === id);
    if (!item || item.status !== "failed") return null;
    Object.assign(item, { status: "queued", attempts: 0, finishedAt: null, error: null });
    return { ...item };
  });
}
