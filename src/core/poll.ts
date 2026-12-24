import { getAdapter } from "../ats/index.js";
import { matchCandidate, matchTracks } from "../filter.js";
import { enrichJob } from "./enrich.js";
import { isLocalStore, type LocalStore, type Store, type MatchRow } from "../store/index.js";
import type { Company, Job, PollRun, Track } from "../types.js";
import { scoreMatch, scoringEnabled } from "./score.js";
import { Telegram } from "../notify/telegram.js";
import { takeInbox } from "../discover/inbox.js";
import { writeHealth } from "./health.js";

export interface CycleResult {
  companies: number;
  ok: number;
  failed: { company: string; error: string }[];
  jobsSeen: number;
  jobsNew: number;
  matched: { track: string; job: Job; company: Company; score: number | null; sent: boolean }[];
  /** Postings from the wide search (sweep inbox) stored and sent in this cycle. */
  discovered: number;
  /** Alerts that passed their track but had not reached Telegram, sent again in this cycle. */
  resent: number;
  /** Alerts still not sent at the end of the cycle (Telegram unreachable); the next cycle tries again. */
  unsent: number;
  /** Errors handling single postings (the cycle goes on). */
  jobErrors: string[];
}

export interface CycleOptions {
  concurrency?: number;
  notify?: Telegram | null; // null = dry run
  score?: boolean;
  /** Treat a company's first poll like any other (alerts for everything open). Default false. */
  includeBaseline?: boolean;
  log?: (msg: string) => void;
}

export async function pollCompany(store: Store, company: Company): Promise<{ created: Job[]; baseline: boolean; run: PollRun }> {
  const startedAt = new Date().toISOString();
  try {
    const jobs = await getAdapter(company.ats).fetchJobs(company.slug);
    const { created, seen, baseline } = await store.upsertJobs(company.id, jobs);
    const run: PollRun = { companyId: company.id, startedAt, ok: true, jobsSeen: seen, jobsNew: baseline ? 0 : created.length, error: null };
    await store.logRun(run);
    await store.setCompanyPollResult(company.id, { ok: true });
    return { created, baseline, run };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    const run: PollRun = { companyId: company.id, startedAt, ok: false, jobsSeen: 0, jobsNew: 0, error };
    await store.logRun(run);
    await store.setCompanyPollResult(company.id, { ok: false, error });
    return { created: [], baseline: false, run };
  }
}

/** One full cycle: poll every active company, match new jobs against tracks, score, notify. */
export async function runCycle(store: Store, opts: CycleOptions = {}): Promise<CycleResult> {
  const log = opts.log ?? (() => {});
  const companies = await store.listCompanies(true);
  const tracks = await store.getTracks();
  const result: CycleResult = { companies: companies.length, ok: 0, failed: [], jobsSeen: 0, jobsNew: 0, matched: [], discovered: 0, resent: 0, unsent: 0, jobErrors: [] };
  if (opts.notify) await resendUnsent(store, tracks, opts.notify, result, log);
  if (opts.notify && isLocalStore(store)) {
    await deliverDiscovered(store, tracks, opts.notify, result, log).catch((e) => {
      result.jobErrors.push(`wide search delivery: ${e instanceof Error ? e.message : e}`);
      log(`✗ wide search delivery: ${e instanceof Error ? e.message : e}`);
    });
  }

  const queue = [...companies];
  const workers = Array.from({ length: opts.concurrency ?? 6 }, async () => {
    for (let c = queue.shift(); c; c = queue.shift()) {
      const { created, baseline, run } = await pollCompany(store, c);
      if (!run.ok) {
        result.failed.push({ company: c.name, error: run.error ?? "error" });
        log(`✗ ${c.name}: ${run.error}`);
        continue;
      }
      result.ok++;
      result.jobsSeen += run.jobsSeen;
      if (baseline && !opts.includeBaseline) {
        // First poll of this company: store the open postings as the baseline, do not alert on them.
        // They are still matched silently so `matches` shows what the board already had.
        const silent = created.flatMap((job) => {
          const hits = matchTracks(job, tracks);
          return hits.length ? [{ jobId: job.id, trackKey: (hits.find((t) => t.mode === "active") ?? hits[0]).key, status: "watched" as const }] : [];
        });
        if (silent.length) await store.createMatches(silent);
        log(`✓ ${c.name}: ${run.jobsSeen} open, baseline stored (${silent.length} already match)`);
        continue;
      }
      result.jobsNew += created.length;
      // Only boards with news: 190 "0 new" lines a cycle pushed the volatile journal down to about a day.
      if (created.length) log(`✓ ${c.name}: ${run.jobsSeen} open, ${created.length} new`);
      for (const job of created) {
        // One posting must not take the cycle down: its match stays unsent and the next cycle's outbox retries it.
        await handleNewJob(store, c, job, tracks, opts, result).catch((e) => {
          const msg = `${c.name} / ${job.title}: ${e instanceof Error ? e.message : e}`;
          result.jobErrors.push(msg);
          log(`✗ ${msg}`);
        });
      }
    }
  });
  await Promise.all(workers);
  if (opts.notify) {
    const pending = await unsentMatches(store, tracks);
    result.unsent = pending.length;
    const oldest = pending.reduce<string | null>((a, m) => (!a || m.job.firstSeenAt < a ? m.job.firstSeenAt : a), null);
    writeHealth({ cycleAt: new Date().toISOString(), unsent: pending.length, oldestUnsentAt: oldest, jobErrors: result.jobErrors.length, boardsFailed: result.failed.length });
  }
  return result;
}

/** Titles of the company's other postings already marked applied, for the 📌 line on a new alert. */
async function companyHistory(store: Store, m: Pick<MatchRow, "id" | "company">): Promise<string[]> {
  const name = m.company.name.toLowerCase();
  return (await store.listMatches({ status: ["applied"], limit: 100_000 }))
    .filter((x) => x.id !== m.id && x.company.name.toLowerCase() === name)
    .map((x) => x.job.title);
}

/** How far back the outbox looks: older unsent alerts are stale (and the November backlog left some on purpose). */
const OUTBOX_DAYS = 21;
const OUTBOX_PER_CYCLE = 10;

/**
 * Matches that should have reached Telegram and did not: an active track, a score at or above its threshold
 * (or no score, which the poll also sends), status still "new", no message id, the posting open and recent.
 */
export async function unsentMatches(store: Store, tracks: Track[]): Promise<MatchRow[]> {
  const byKey = new Map(tracks.map((t) => [t.key, t]));
  const since = new Date(Date.now() - OUTBOX_DAYS * 86_400_000).toISOString();
  return (await store.listMatches({ status: ["new"], since, limit: 100_000 })).filter((m) => {
    const t = byKey.get(m.trackKey);
    return t?.mode === "active" && !m.telegramMessageId && !m.job.closedAt && (m.score == null || m.score >= t.scoreThreshold);
  });
}

/** Outbox: send what earlier cycles could not (Telegram unreachable, a cycle that crashed between storing and sending). */
async function resendUnsent(store: Store, tracks: Track[], notify: Telegram, result: CycleResult, log: (m: string) => void): Promise<void> {
  const pending = (await unsentMatches(store, tracks)).sort((a, b) => a.job.firstSeenAt.localeCompare(b.job.firstSeenAt));
  for (const m of pending.slice(0, OUTBOX_PER_CYCLE)) {
    try {
      const messageId = await notify.sendMatch(m, await companyHistory(store, m));
      await store.updateMatch(m.id, { status: "sent", sentAt: new Date().toISOString(), telegramMessageId: messageId });
      result.resent++;
      log(`↻ resent: ${m.company.name}: ${m.job.title}`);
    } catch (e) {
      log(`✗ outbox: ${m.company.name}: ${m.job.title}: ${e instanceof Error ? e.message : e}`);
      return; // Telegram is down: stop here, the next cycle retries
    }
  }
}

/**
 * Wide search: take the best few scored postings the sweep left in data/sweep-inbox.json, store them and send
 * the alerts. A few per cycle (SWEEP_ALERTS_PER_CYCLE, default 6) so a big first sweep arrives as a trickle;
 * the rest wait in the inbox for the next cycles.
 */
async function deliverDiscovered(store: LocalStore, tracks: Track[], notify: Telegram, result: CycleResult, log: (m: string) => void): Promise<void> {
  const items = takeInbox(Number(process.env.SWEEP_ALERTS_PER_CYCLE ?? 6));
  for (const it of items) {
    const added = await store.addDiscoveredJob(it.company, it.job);
    if (!added) continue;
    const track = tracks.find((t) => t.key === it.trackKey);
    const [match] = await store.createMatches([{ jobId: added.job.id, trackKey: it.trackKey, status: "new" }]);
    if (!match || !track) continue;
    const reasons = { fit: it.skills?.length ? [`skills: ${it.skills.join(", ")}`, ...it.fit].slice(0, 3) : it.fit, gaps: it.gaps };
    await store.updateMatch(match.id, { score: it.score, reasons });
    try {
      const messageId = await notify.sendMatch({ ...match, score: it.score, reasons }, await companyHistory(store, match));
      await store.updateMatch(match.id, { status: "sent", sentAt: new Date().toISOString(), telegramMessageId: messageId });
    } catch (e) {
      // Stored and scored: the outbox of the next cycle sends it. Keep going so the other taken items are stored too.
      result.jobErrors.push(`wide search: ${added.company.name} / ${added.job.title}: ${e instanceof Error ? e.message : e}`);
      continue;
    }
    result.discovered++;
    result.matched.push({ track: it.trackKey, job: added.job, company: added.company, score: it.score, sent: true });
  }
  if (items.length) log(`wide search: ${result.discovered} alerts from the sweep inbox`);
}

async function handleNewJob(store: Store, company: Company, job: Job, tracks: Track[], opts: CycleOptions, result: CycleResult): Promise<void> {
  // Title fits a track, or the description is known and the skills track may match it (Workday titles outside
  // every track are not fetched per posting: too many requests for a long shot).
  if (!matchCandidate(job, tracks)) return;
  const hadDetails = !!job.description;
  await enrichJob(company, job); // Workday / SmartRecruiters: description and full location come per posting
  if (!hadDetails && job.description) await store.saveJob?.(job);
  const hits = matchTracks(job, tracks);
  if (!hits.length) return;
  // Prefer an active track when several match; one match per job.
  const track = hits.find((t) => t.mode === "active") ?? hits[0];
  const [match] = await store.createMatches([{ jobId: job.id, trackKey: track.key, status: track.mode === "watch" ? "watched" : "new" }]);
  if (!match) return; // already matched earlier
  let row: MatchRow = match;
  if (opts.score !== false && scoringEnabled()) {
    const s = await scoreMatch(job, company, track);
    if (s) {
      await store.updateMatch(match.id, { score: s.score, reasons: { fit: s.fit, gaps: s.gaps } });
      row = { ...match, score: s.score, reasons: { fit: s.fit, gaps: s.gaps } };
    }
  }
  const passes = row.score == null || row.score >= track.scoreThreshold;
  let sent = false;
  if (track.mode === "active" && passes && opts.notify) {
    const messageId = await opts.notify.sendMatch(row, await companyHistory(store, row));
    await store.updateMatch(match.id, { status: "sent", sentAt: new Date().toISOString(), telegramMessageId: messageId });
    sent = true;
  }
  result.matched.push({ track: track.key, job, company, score: row.score, sent });
}
