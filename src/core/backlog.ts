import { getAdapter } from "../ats/index.js";
import { matchTracks, titleCandidate } from "../filter.js";
import type { LocalStore } from "../store/types.js";
import type { MatchRow } from "../store/types.js";
import type { Track } from "../types.js";
import { enrichJob } from "./enrich.js";
import { scoreMatch, scoringEnabled } from "./score.js";
import { Telegram } from "../notify/telegram.js";

/**
 * One-off pass over everything that is open right now, under the current tracks: the poll only matches jobs
 * when they first appear, so postings dropped by older rules, and the baseline of newly added boards, never reach
 * Telegram. Matches what fits, scores unscored matches, then sends the best as normal alerts (with buttons)
 * and the rest that pass the threshold as one summary. Already sent, applied or skipped matches are left alone.
 *
 * Local stores only (SQLite on the VPS, or the JSON file). With the JSON file, stop the poll timer and the bot first.
 */
export interface BacklogOptions {
  notify: Telegram | null; // null = dry run, nothing sent and statuses untouched
  alertMin: number; // score from which a match gets its own alert
  maxAlerts: number;
  /** Only postings published within this many days (ATS publish date; jobs without one are skipped). */
  maxAgeDays?: number;
  concurrency?: number;
  log?: (msg: string) => void;
}

export interface BacklogResult {
  boards: number;
  failed: string[];
  scored: number;
  passing: MatchRow[];
  alerted: number;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export async function runBacklog(store: LocalStore, opts: BacklogOptions): Promise<BacklogResult> {
  const log = opts.log ?? (() => {});
  const tracks = await store.getTracks();
  const byKey = new Map<string, Track>(tracks.map((t) => [t.key, t]));
  const companies = await store.listCompanies(true);
  const result: BacklogResult = { boards: 0, failed: [], scored: 0, passing: [], alerted: 0 };
  const candidates: MatchRow[] = [];

  const queue = [...companies];
  await Promise.all(
    Array.from({ length: opts.concurrency ?? 4 }, async () => {
      for (let c = queue.shift(); c; c = queue.shift()) {
        let fresh;
        try {
          fresh = await getAdapter(c.ats).fetchJobs(c.slug);
        } catch (e) {
          result.failed.push(`${c.name} (${e instanceof Error ? e.message : String(e)})`);
          continue;
        }
        result.boards++;
        await store.upsertJobs(c.id, fresh);
        const raw = new Map(fresh.map((j) => [j.externalId, j]));
        let found = 0;
        for (const job of store.openJobs(c.id)) {
          const r = raw.get(job.externalId);
          const stored = job.description;
          if (r?.description && !job.description) job.description = r.description; // stores drop unmatched descriptions
          const existing = store.matchForJob(job.id);
          if (existing && existing.status !== "watched") continue; // already in Telegram or decided
          if (existing && existing.score != null) continue; // scored (and summarized) by an earlier backlog run
          if (!titleCandidate(job, tracks)) continue;
          if (opts.maxAgeDays != null) {
            const t = job.postedAt ? Date.parse(job.postedAt) : NaN;
            if (!Number.isFinite(t) || Date.now() - t > opts.maxAgeDays * 86_400_000) continue;
          }
          await enrichJob(c, job);
          if (job.description !== stored) await store.saveJob(job); // it may match below: keep its description
          const hits = matchTracks(job, tracks).filter((t) => t.mode === "active");
          if (!hits.length) continue;
          let m = existing;
          if (!m) [m] = await store.createMatches([{ jobId: job.id, trackKey: hits[0].key, status: "watched" }]);
          if (!m) continue;
          if (m.score == null && scoringEnabled()) {
            const track = byKey.get(m.trackKey) ?? hits[0];
            const s = await scoreMatch(job, c, track);
            if (s) {
              await store.updateMatch(m.id, { score: s.score, reasons: { fit: s.fit, gaps: s.gaps } });
              m = { ...m, score: s.score, reasons: { fit: s.fit, gaps: s.gaps } };
              result.scored++;
            }
          }
          candidates.push(m);
          found++;
        }
        log(`✓ ${c.name}: ${fresh.length} open, ${found} in backlog`);
      }
    }),
  );

  const threshold = (m: MatchRow) => byKey.get(m.trackKey)?.scoreThreshold ?? 6;
  result.passing = candidates
    .filter((m) => m.score != null && m.score >= threshold(m))
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || b.job.firstSeenAt.localeCompare(a.job.firstSeenAt));

  if (!opts.notify) return result;

  const alerts = result.passing.filter((m) => (m.score ?? 0) >= opts.alertMin).slice(0, opts.maxAlerts);
  const rest = result.passing.filter((m) => !alerts.includes(m));
  const header =
    `🗂 <b>Backlog</b>: ${result.passing.length} open roles` +
    (opts.maxAgeDays != null ? ` posted in the last ${opts.maxAgeDays} days` : "") +
    ` that had not reached Telegram (new rules, tracks or boards) score ${Math.min(...result.passing.map(threshold), 6)}+.` +
    (alerts.length ? ` The top ${alerts.length} follow as separate alerts with buttons.` : "") +
    (rest.length ? ` The rest below; use /prep &lt;link&gt; for any of them.` : "");
  const LIST_MAX = 80; // about three Telegram messages
  const lines = rest
    .slice(0, LIST_MAX)
    .map((m) => `${m.score} · ${esc(m.company.name)} · <a href="${esc(m.job.url)}">${esc(m.job.title)}</a> · ${esc((m.job.location ?? "?").slice(0, 60))}`);
  if (rest.length > LIST_MAX) lines.push(`… and ${rest.length - LIST_MAX} more with lower scores (kept as watched in RoleRadar).`);
  // Telegram caps a message at 4096 characters.
  const chunks: string[] = [];
  let cur = header;
  for (const l of lines) {
    if (cur.length + l.length + 1 > 3900) { chunks.push(cur); cur = ""; }
    cur += (cur ? "\n" : "") + l;
  }
  if (cur) chunks.push(cur);
  for (const t of chunks) await opts.notify.sendText(t);
  for (const m of alerts) {
    const messageId = await opts.notify.sendMatch(m);
    await store.updateMatch(m.id, { status: "sent", sentAt: new Date().toISOString(), telegramMessageId: messageId });
    result.alerted++;
  }
  return result;
}
