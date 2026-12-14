import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT } from "../config.js";
import { getAdapter } from "../ats/index.js";
import { HttpError } from "../ats/http.js";
import { matchTracks, matchCandidate, skillGroups } from "../filter.js";
import { enrichJob } from "../core/enrich.js";
import { scoreMatch, scoringEnabled } from "../core/score.js";
import type { Company, Job, RawJob, Track } from "../types.js";
import { SWEEPABLE, boardKey, discover, hotBoardKeys, loadBoards, saveBoards, type Board } from "./boards.js";
import { pushInbox, type InboxItem } from "./inbox.js";

/**
 * Wide search, part 2: read the boards from data/boards.json, match new postings against the tracks,
 * score the matches with the LLM under a daily cap, and hand those that pass to the poll (sweep-inbox.json).
 *
 * - Warm boards (a match in the last 30 days) are read on every run; cold ones in slices, so each is read about
 *   once a day when the timer runs every 2 hours.
 * - The first read of a board looks only at postings published in the last BACKFILL_DAYS; later reads look at
 *   every posting not seen before.
 * - Postings matched but not scored (daily cap reached, LLM error) are not marked seen and come back next run.
 * - state.json is never written here (see inbox.ts).
 */

const SEEN_FILE = resolve(ROOT, "data/sweep-seen.json");
const BUDGET_FILE = resolve(ROOT, "data/sweep-budget.json");
const DAY = 86_400_000;

export interface SweepOptions {
  dry?: boolean; // no LLM, nothing written: show what would match
  all?: boolean; // every live board, not just this run's slice
  score?: boolean;
  log?: (m: string) => void;
}

export interface SweepResult {
  boards: number;
  failed: number;
  dead: number;
  jobsSeen: number;
  newJobs: number;
  hits: number;
  byTrack: Record<string, number>;
  scored: number;
  passed: number;
  pending: number; // matched, waiting for tomorrow's scoring budget
  newWarm: number; // boards with their first match
  sample: { company: string; title: string; track: string; score: number | null }[];
}

/** Tracks the sweep uses: the main line and the bridges whose LLM score is worth paying for. */
function sweepTracks(all: Track[]): Track[] {
  const keys = (process.env.SWEEP_TRACKS ?? "implementation,skills,support-l3,entry").split(",").map((s) => s.trim());
  return all.filter((t) => keys.includes(t.key) && t.mode !== "off");
}

function readJson<T>(file: string, fallback: T): T {
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : fallback;
}

function writeJson(file: string, data: unknown): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(data));
  renameSync(tmp, file);
}

interface Hit {
  board: Board;
  job: RawJob;
  track: Track;
  skills: string[] | null;
}

export async function runSweep(allTracks: Track[], opts: SweepOptions = {}): Promise<SweepResult> {
  const log = opts.log ?? (() => {});
  const tracks = sweepTracks(allTracks);
  const order = new Map(tracks.map((t, i) => [t.key, i]));

  let file = loadBoards();
  // Refresh the board list weekly (and on the very first run).
  if (!opts.dry && (!file.refreshedAt || Date.now() - Date.parse(file.refreshedAt) > 7 * DAY)) {
    const d = await discover({ log });
    log(`discover: +${d.added} boards, ${d.total} in the list`);
    file = loadBoards();
  }
  const hot = hotBoardKeys();
  const live = Object.entries(file.boards).filter(([k, b]) => !b.dead && !hot.has(k) && SWEEPABLE.includes(b.ats));
  const now = Date.now();
  const warm = live.filter(([, b]) => b.lastHitAt && now - Date.parse(b.lastHitAt) < 30 * DAY);
  const coldDue = live
    .filter(([, b]) => !(b.lastHitAt && now - Date.parse(b.lastHitAt) < 30 * DAY))
    .filter(([, b]) => !b.lastCheckedAt || now - Date.parse(b.lastCheckedAt) > 20 * 3600_000)
    .sort(([, a], [, b]) => (a.lastCheckedAt ?? "").localeCompare(b.lastCheckedAt ?? ""));
  const perRun = Number(process.env.SWEEP_COLD_PER_RUN ?? 350);
  const batch = opts.all ? live : [...warm, ...coldDue.slice(0, perRun)];

  const seen = readJson<Record<string, string[]>>(SEEN_FILE, {});
  const backfillDays = Number(process.env.SWEEP_BACKFILL_DAYS ?? 14);
  const result: SweepResult = { boards: 0, failed: 0, dead: 0, jobsSeen: 0, newJobs: 0, hits: 0, byTrack: {}, scored: 0, passed: 0, pending: 0, newWarm: 0, sample: [] };
  const hits: Hit[] = [];
  const nextSeen = new Map<string, Set<string>>(); // board key -> ids to remember (hits added after scoring)

  const queue = [...batch];
  await Promise.all(
    Array.from({ length: Number(process.env.SWEEP_CONCURRENCY ?? 8) }, async () => {
      for (let e = queue.shift(); e; e = queue.shift()) {
        const [key, board] = e;
        let jobs: RawJob[];
        try {
          jobs = await getAdapter(board.ats).fetchJobs(board.slug);
        } catch (err) {
          result.failed++;
          board.fails++;
          board.lastCheckedAt = new Date().toISOString();
          if (err instanceof HttpError && err.status === 404 && board.fails >= 2) { board.dead = true; result.dead++; }
          continue;
        }
        result.boards++;
        board.fails = 0;
        board.lastCheckedAt = new Date().toISOString();
        board.jobs = jobs.length;
        result.jobsSeen += jobs.length;
        const before = seen[key];
        const firstRead = !before;
        const known = new Set(before ?? []);
        const remember = new Set<string>();
        for (const j of jobs) {
          if (known.has(j.externalId)) { remember.add(j.externalId); continue; }
          if (firstRead) {
            const t = j.postedAt ? Date.parse(j.postedAt) : NaN;
            if (!Number.isFinite(t) || now - t > backfillDays * DAY) { remember.add(j.externalId); continue; }
          }
          result.newJobs++;
          if (!matchCandidate(j, tracks)) { remember.add(j.externalId); continue; }
          await enrichJob({ ats: board.ats, slug: board.slug }, j); // SmartRecruiters: description per posting
          const matched = matchTracks(j, tracks).filter((t) => t.mode === "active");
          if (!matched.length) { remember.add(j.externalId); continue; }
          const track = matched[0];
          hits.push({ board, job: j, track, skills: track.description ? skillGroups(j.description, track.description) : null });
          result.byTrack[track.key] = (result.byTrack[track.key] ?? 0) + 1;
          if (!board.lastHitAt || now - Date.parse(board.lastHitAt) >= 30 * DAY) result.newWarm++;
          board.lastHitAt = new Date().toISOString();
        }
        nextSeen.set(key, remember);
      }
    }),
  );
  result.hits = hits.length;
  log(`read ${result.boards}/${batch.length} boards (${warm.length} warm), ${result.failed} failed, ${result.jobsSeen} open, ${result.newJobs} new, ${hits.length} match`);

  // Score the best candidates first: main line before bridges, newest first, within today's budget.
  hits.sort((a, b) => order.get(a.track.key)! - order.get(b.track.key)! || (b.job.postedAt ?? "").localeCompare(a.job.postedAt ?? ""));
  const today = new Date().toISOString().slice(0, 10);
  const budget = readJson<{ day: string; scored: number }>(BUDGET_FILE, { day: today, scored: 0 });
  if (budget.day !== today) Object.assign(budget, { day: today, scored: 0 });
  const cap = Number(process.env.SWEEP_SCORE_CAP ?? 400);
  const scoring = !opts.dry && opts.score !== false && scoringEnabled();
  const inbox: InboxItem[] = [];

  const toScore = scoring ? hits.slice(0, Math.max(0, cap - budget.scored)) : [];
  const scoreQueue = [...toScore];
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      for (let h = scoreQueue.shift(); h; h = scoreQueue.shift()) {
        const company: Company = { id: boardKey(h.board.ats, h.board.slug), name: h.board.name, ats: h.board.ats, slug: h.board.slug, active: false, source: "discovery" };
        const job: Job = { ...h.job, id: "sweep", companyId: company.id, firstSeenAt: new Date().toISOString(), closedAt: null };
        const s = await scoreMatch(job, company, h.track);
        budget.scored++;
        if (!s) continue; // LLM error: stays unseen, retried next run
        result.scored++;
        nextSeen.get(boardKey(h.board.ats, h.board.slug))?.add(h.job.externalId);
        if (result.sample.length < 40) result.sample.push({ company: h.board.name, title: h.job.title, track: h.track.key, score: s.score });
        if (s.score < h.track.scoreThreshold) continue;
        result.passed++;
        inbox.push({
          company: { name: h.board.name, ats: h.board.ats, slug: h.board.slug },
          job: h.job, trackKey: h.track.key, score: s.score, fit: s.fit, gaps: s.gaps, skills: h.skills,
          foundAt: new Date().toISOString(),
        });
      }
    }),
  );
  result.pending = hits.length - toScore.length;
  if (!scoring) for (const h of hits.slice(0, 40)) result.sample.push({ company: h.board.name, title: h.job.title, track: h.track.key, score: null });

  if (opts.dry) return result;
  for (const [key, ids] of nextSeen) seen[key] = [...ids];
  writeJson(SEEN_FILE, seen);
  writeJson(BUDGET_FILE, budget);
  saveBoards(file);
  pushInbox(inbox);
  return result;
}
