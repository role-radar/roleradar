import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { Company, Job, Match, PollRun, RawJob, Track } from "../types.js";
import type { LocalStore, MatchRow, UpsertResult } from "./types.js";
import { ROOT, loadCompaniesFile, loadTracksFile } from "../config.js";

/**
 * SQLite store (node:sqlite, built into Node 22+), the VPS default since 2026-12-24.
 *
 * Replaces the JSON file store, which every process loaded whole and wrote back whole: the poll held its copy for
 * most of a cycle and overwrote button presses and `prep mark` calls made meanwhile, and it rewrote 40 MB about
 * 560 times a cycle. Here every call reads and writes only its rows; WAL lets the poll, the bot and ssh CLI calls
 * work at the same time, and a busy writer makes the others wait instead of failing.
 *
 * Same data policy as the file store: descriptions are kept only for matched jobs (they feed the LLM score and
 * the package), and closed jobs that never matched are dropped after 30 days.
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, ats TEXT NOT NULL, slug TEXT NOT NULL,
  active INTEGER NOT NULL, source TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, company_id TEXT NOT NULL, external_id TEXT NOT NULL, title TEXT NOT NULL,
  location TEXT, remote INTEGER, url TEXT NOT NULL, description TEXT, posted_at TEXT, department TEXT,
  compensation TEXT, first_seen_at TEXT NOT NULL, closed_at TEXT,
  UNIQUE (company_id, external_id)
);
CREATE INDEX IF NOT EXISTS jobs_first_seen ON jobs (first_seen_at);
CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL UNIQUE, track_key TEXT NOT NULL, score INTEGER, reasons TEXT,
  status TEXT NOT NULL, sent_at TEXT, telegram_message_id INTEGER
);
CREATE INDEX IF NOT EXISTS matches_status ON matches (status);
CREATE INDEX IF NOT EXISTS matches_message ON matches (telegram_message_id);
CREATE TABLE IF NOT EXISTS runs (
  company_id TEXT NOT NULL, started_at TEXT NOT NULL, ok INTEGER NOT NULL, jobs_seen INTEGER NOT NULL,
  jobs_new INTEGER NOT NULL, error TEXT
);
`;

const PURGE_AFTER_MS = 30 * 24 * 3600 * 1000;
const KEEP_RUNS = 3000;

type Row = Record<string, SQLInputValue>;

const bool = (v: boolean | null | undefined): number | null => (v == null ? null : v ? 1 : 0);
const unbool = (v: unknown): boolean | null => (v == null ? null : Number(v) === 1);
const str = (v: unknown): string | null => (v == null ? null : String(v));

function toCompany(r: Row, p = ""): Company {
  return {
    id: String(r[`${p}id`]), name: String(r[`${p}name`]), ats: String(r[`${p}ats`]) as Company["ats"], slug: String(r[`${p}slug`]),
    active: Number(r[`${p}active`]) === 1, source: String(r[`${p}source`]) as Company["source"],
  };
}

function toJob(r: Row, p = ""): Job {
  return {
    id: String(r[`${p}id`]), companyId: String(r[`${p}company_id`]), externalId: String(r[`${p}external_id`]), title: String(r[`${p}title`]),
    location: str(r[`${p}location`]), remote: unbool(r[`${p}remote`]), url: String(r[`${p}url`]), description: str(r[`${p}description`]),
    postedAt: str(r[`${p}posted_at`]), department: str(r[`${p}department`]), compensation: str(r[`${p}compensation`]),
    firstSeenAt: String(r[`${p}first_seen_at`]), closedAt: str(r[`${p}closed_at`]),
  };
}

// One SELECT for a match with its job and company; columns prefixed so names do not collide.
const MATCH_SELECT = `
SELECT m.id AS m_id, m.job_id AS m_job_id, m.track_key AS m_track_key, m.score AS m_score, m.reasons AS m_reasons,
       m.status AS m_status, m.sent_at AS m_sent_at, m.telegram_message_id AS m_telegram_message_id,
       j.id AS j_id, j.company_id AS j_company_id, j.external_id AS j_external_id, j.title AS j_title, j.location AS j_location,
       j.remote AS j_remote, j.url AS j_url, j.description AS j_description, j.posted_at AS j_posted_at,
       j.department AS j_department, j.compensation AS j_compensation, j.first_seen_at AS j_first_seen_at, j.closed_at AS j_closed_at,
       c.id AS c_id, c.name AS c_name, c.ats AS c_ats, c.slug AS c_slug, c.active AS c_active, c.source AS c_source
FROM matches m JOIN jobs j ON j.id = m.job_id JOIN companies c ON c.id = j.company_id`;

function toMatch(r: Row): MatchRow {
  return {
    id: String(r.m_id), jobId: String(r.m_job_id), trackKey: String(r.m_track_key),
    score: r.m_score == null ? null : Number(r.m_score),
    reasons: r.m_reasons == null ? null : (JSON.parse(String(r.m_reasons)) as Match["reasons"]),
    status: String(r.m_status) as Match["status"], sentAt: str(r.m_sent_at),
    telegramMessageId: r.m_telegram_message_id == null ? null : Number(r.m_telegram_message_id),
    job: toJob(r, "j_"), company: toCompany(r, "c_"),
  };
}

export class SqliteStore implements LocalStore {
  readonly db: DatabaseSync;

  constructor(readonly file = resolve(ROOT, "data/roleradar.db"), opts: { syncCompanies?: boolean } = {}) {
    mkdirSync(resolve(file, ".."), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 30000;");
    this.db.exec(SCHEMA);
    if (opts.syncCompanies !== false) this.syncCompanies();
  }

  /** config/companies.yaml is the source of truth: add new boards, refresh name/active. */
  private syncCompanies(): void {
    const get = this.db.prepare("SELECT name, active FROM companies WHERE id = ?");
    const ins = this.db.prepare("INSERT INTO companies (id, name, ats, slug, active, source) VALUES (?, ?, ?, ?, ?, ?)");
    const upd = this.db.prepare("UPDATE companies SET name = ?, active = ? WHERE id = ?");
    const wanted = loadCompaniesFile();
    const changes = wanted.filter((c) => {
      const row = get.get(`${c.ats}:${c.slug}`) as Row | undefined;
      return !row || row.name !== c.name || Number(row.active) !== (c.active ? 1 : 0);
    });
    // A board removed from the file, or moved to another ATS (Cribl, 2026-12-24), must stop being polled.
    const ids = new Set(wanted.map((c) => `${c.ats}:${c.slug}`));
    const gone = (this.db.prepare("SELECT id FROM companies WHERE source = 'manual' AND active = 1").all() as Row[])
      .map((r) => String(r.id))
      .filter((id) => !ids.has(id));
    if (!changes.length && !gone.length) return;
    this.tx(() => {
      for (const c of changes) {
        const id = `${c.ats}:${c.slug}`;
        if (get.get(id)) upd.run(c.name, c.active ? 1 : 0, id);
        else ins.run(id, c.name, c.ats, c.slug, c.active ? 1 : 0, c.source);
      }
      const off = this.db.prepare("UPDATE companies SET active = 0 WHERE id = ?");
      // Nobody reads that board any more, so its postings would stay "open" forever (two stale Cribl alerts, 2026-12-24).
      const closeJobs = this.db.prepare("UPDATE jobs SET closed_at = ? WHERE company_id = ? AND closed_at IS NULL");
      const now = new Date().toISOString();
      for (const id of gone) { off.run(id); closeJobs.run(now, id); }
    });
  }

  /** Run `fn` in one write transaction (BEGIN IMMEDIATE: take the write lock up front, wait if it is busy). */
  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  close(): void {
    this.db.close();
  }

  async listCompanies(activeOnly = true): Promise<Company[]> {
    const rows = this.db.prepare(`SELECT * FROM companies ${activeOnly ? "WHERE active = 1" : ""} ORDER BY name`).all() as Row[];
    return rows.map((r) => toCompany(r));
  }

  async upsertCompany(c: Omit<Company, "id">): Promise<Company> {
    const id = `${c.ats}:${c.slug}`;
    this.db
      .prepare("INSERT INTO companies (id, name, ats, slug, active, source) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, active = excluded.active")
      .run(id, c.name, c.ats, c.slug, c.active ? 1 : 0, c.source);
    return toCompany(this.db.prepare("SELECT * FROM companies WHERE id = ?").get(id) as Row);
  }

  async setCompanyPollResult(): Promise<void> {
    /* tracked via runs */
  }

  async upsertJobs(companyId: string, jobs: RawJob[]): Promise<UpsertResult> {
    const now = new Date().toISOString();
    return this.tx(() => {
      const existing = new Map(
        (this.db.prepare("SELECT id, external_id, title, location, remote, url, compensation, closed_at FROM jobs WHERE company_id = ?").all(companyId) as Row[])
          .map((r) => [String(r.external_id), r]),
      );
      const baseline = existing.size === 0;
      // Descriptions of jobs that had their chance to match in an earlier cycle and did not.
      this.db
        .prepare("UPDATE jobs SET description = NULL WHERE company_id = ? AND description IS NOT NULL AND NOT EXISTS (SELECT 1 FROM matches m WHERE m.job_id = jobs.id)")
        .run(companyId);
      const ins = this.db.prepare(
        "INSERT INTO jobs (id, company_id, external_id, title, location, remote, url, description, posted_at, department, compensation, first_seen_at, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)",
      );
      const upd = this.db.prepare("UPDATE jobs SET title = ?, location = ?, remote = ?, url = ?, compensation = ?, closed_at = NULL WHERE id = ?");
      const created: Job[] = [];
      const seen = new Set<string>();
      for (const r of jobs) {
        if (seen.has(r.externalId)) continue; // a board listing one posting twice
        seen.add(r.externalId);
        const e = existing.get(r.externalId);
        if (e) {
          const same = e.title === r.title && e.location === r.location && unbool(e.remote) === r.remote && e.url === r.url && e.compensation === r.compensation && e.closed_at == null;
          if (!same) upd.run(r.title, r.location, bool(r.remote), r.url, r.compensation, String(e.id));
        } else {
          const j: Job = { id: randomUUID(), companyId, firstSeenAt: now, closedAt: null, ...r };
          ins.run(j.id, companyId, j.externalId, j.title, j.location, bool(j.remote), j.url, j.description, j.postedAt, j.department, j.compensation, now);
          created.push(j);
        }
      }
      const close = this.db.prepare("UPDATE jobs SET closed_at = ? WHERE id = ?");
      let closed = 0;
      for (const [ext, e] of existing) {
        if (!seen.has(ext) && e.closed_at == null) {
          close.run(now, String(e.id));
          closed++;
        }
      }
      this.db
        .prepare("DELETE FROM jobs WHERE company_id = ? AND closed_at IS NOT NULL AND closed_at < ? AND NOT EXISTS (SELECT 1 FROM matches m WHERE m.job_id = jobs.id)")
        .run(companyId, new Date(Date.now() - PURGE_AFTER_MS).toISOString());
      return { created, seen: jobs.length, closed, baseline };
    });
  }

  async saveJob(job: Job): Promise<void> {
    this.db
      .prepare("UPDATE jobs SET title = ?, location = ?, remote = ?, url = ?, description = ?, posted_at = ?, department = ?, compensation = ? WHERE id = ?")
      .run(job.title, job.location, bool(job.remote), job.url, job.description, job.postedAt, job.department, job.compensation, job.id);
  }

  async getTracks(): Promise<Track[]> {
    return loadTracksFile();
  }

  private matchById(id: string): MatchRow | null {
    const r = this.db.prepare(`${MATCH_SELECT} WHERE m.id = ?`).get(id) as Row | undefined;
    return r ? toMatch(r) : null;
  }

  async createMatches(rows: { jobId: string; trackKey: string; status: Match["status"] }[]): Promise<MatchRow[]> {
    const ins = this.db.prepare(
      "INSERT INTO matches (id, job_id, track_key, score, reasons, status, sent_at, telegram_message_id) VALUES (?, ?, ?, NULL, NULL, ?, NULL, NULL) ON CONFLICT (job_id) DO NOTHING",
    );
    const ids = this.tx(() =>
      rows.flatMap((r) => {
        const id = randomUUID();
        return Number(ins.run(id, r.jobId, r.trackKey, r.status).changes) === 1 ? [id] : []; // one match per job
      }),
    );
    return ids.map((id) => this.matchById(id)).filter((m): m is MatchRow => m !== null);
  }

  async updateMatch(matchId: string, patch: Partial<Pick<MatchRow, "score" | "reasons" | "status" | "sentAt" | "telegramMessageId">>): Promise<void> {
    const cols: Record<string, SQLInputValue> = {};
    if ("score" in patch) cols.score = patch.score ?? null;
    if ("reasons" in patch) cols.reasons = patch.reasons == null ? null : JSON.stringify(patch.reasons);
    if ("status" in patch && patch.status) cols.status = patch.status;
    if ("sentAt" in patch) cols.sent_at = patch.sentAt ?? null;
    if ("telegramMessageId" in patch) cols.telegram_message_id = patch.telegramMessageId ?? null;
    const keys = Object.keys(cols);
    if (!keys.length) return;
    const r = this.db.prepare(`UPDATE matches SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).run(...keys.map((k) => cols[k]), matchId);
    if (Number(r.changes) === 0) throw new Error(`match ${matchId} not found`);
  }

  async listMatches(opts: { status?: Match["status"][]; since?: string; limit?: number } = {}): Promise<MatchRow[]> {
    const where: string[] = [];
    const args: SQLInputValue[] = [];
    if (opts.status?.length) {
      where.push(`m.status IN (${opts.status.map(() => "?").join(", ")})`);
      args.push(...opts.status);
    }
    if (opts.since) {
      where.push("j.first_seen_at >= ?");
      args.push(opts.since);
    }
    const sql = `${MATCH_SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY COALESCE(m.score, 0) DESC, j.first_seen_at DESC LIMIT ?`;
    return (this.db.prepare(sql).all(...args, opts.limit ?? 100) as Row[]).map(toMatch);
  }

  async logRun(run: PollRun): Promise<void> {
    this.db
      .prepare("INSERT INTO runs (company_id, started_at, ok, jobs_seen, jobs_new, error) VALUES (?, ?, ?, ?, ?, ?)")
      .run(run.companyId, run.startedAt, run.ok ? 1 : 0, run.jobsSeen, run.jobsNew, run.error);
    this.db.prepare("DELETE FROM runs WHERE rowid <= (SELECT MAX(rowid) FROM runs) - ?").run(KEEP_RUNS);
  }

  /** Wide search: one posting of a board outside companies.yaml (company kept inactive). Null when already stored. */
  async addDiscoveredJob(c: { name: string; ats: Company["ats"]; slug: string }, r: RawJob): Promise<{ company: Company; job: Job } | null> {
    const id = `${c.ats}:${c.slug}`;
    return this.tx(() => {
      this.db
        .prepare("INSERT INTO companies (id, name, ats, slug, active, source) VALUES (?, ?, ?, ?, 0, 'discovery') ON CONFLICT (id) DO NOTHING")
        .run(id, c.name, c.ats, c.slug);
      const company = toCompany(this.db.prepare("SELECT * FROM companies WHERE id = ?").get(id) as Row);
      if (this.db.prepare("SELECT 1 FROM jobs WHERE company_id = ? AND external_id = ?").get(id, r.externalId)) return null;
      const job: Job = { id: randomUUID(), companyId: id, firstSeenAt: new Date().toISOString(), closedAt: null, ...r };
      this.db
        .prepare("INSERT INTO jobs (id, company_id, external_id, title, location, remote, url, description, posted_at, department, compensation, first_seen_at, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)")
        .run(job.id, id, job.externalId, job.title, job.location, bool(job.remote), job.url, job.description, job.postedAt, job.department, job.compensation, job.firstSeenAt);
      return { company, job };
    });
  }

  /** Open jobs of one company (copies: pass changed ones to saveJob). For `backlog`. */
  openJobs(companyId: string): Job[] {
    return (this.db.prepare("SELECT * FROM jobs WHERE company_id = ? AND closed_at IS NULL").all(companyId) as Row[]).map((r) => toJob(r));
  }

  /** The match for a job, if any (one match per job). For `backlog`. */
  matchForJob(jobId: string): MatchRow | null {
    const r = this.db.prepare(`${MATCH_SELECT} WHERE m.job_id = ?`).get(jobId) as Row | undefined;
    return r ? toMatch(r) : null;
  }

  /** Consistent copy of the database while others keep writing (`backup` command). */
  backupTo(path: string): void {
    this.db.prepare("VACUUM INTO ?").run(path);
  }

  counts(): Record<string, number> {
    const n = (t: string) => Number((this.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as Row).n);
    return { companies: n("companies"), jobs: n("jobs"), matches: n("matches"), runs: n("runs") };
  }

  /**
   * One-off import of the JSON file store (data/state.json): ids are kept, since Telegram buttons carry match ids.
   * A job listed twice for the same board keeps its first id; a match whose job is missing is skipped.
   */
  importState(state: {
    companies: Company[];
    jobs: Job[];
    matches: (Match & { id: string; sentAt: string | null; telegramMessageId: number | null })[];
    runs: PollRun[];
  }): { companies: number; jobs: number; matches: number; runs: number; duplicateJobs: number; orphanMatches: number } {
    return this.tx(() => {
      const out = { companies: 0, jobs: 0, matches: 0, runs: 0, duplicateJobs: 0, orphanMatches: 0 };
      const c = this.db.prepare("INSERT INTO companies (id, name, ats, slug, active, source) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, active = excluded.active, source = excluded.source");
      for (const x of state.companies) {
        c.run(x.id, x.name, x.ats, x.slug, x.active ? 1 : 0, x.source ?? "manual");
        out.companies++;
      }
      const j = this.db.prepare(
        "INSERT INTO jobs (id, company_id, external_id, title, location, remote, url, description, posted_at, department, compensation, first_seen_at, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
      );
      const jobIds = new Set<string>();
      for (const x of state.jobs) {
        const r = j.run(x.id, x.companyId, x.externalId, x.title, x.location ?? null, bool(x.remote), x.url, x.description ?? null, x.postedAt ?? null, x.department ?? null, x.compensation ?? null, x.firstSeenAt, x.closedAt ?? null);
        if (Number(r.changes) === 1) { jobIds.add(x.id); out.jobs++; } else out.duplicateJobs++;
      }
      const m = this.db.prepare(
        "INSERT INTO matches (id, job_id, track_key, score, reasons, status, sent_at, telegram_message_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
      );
      for (const x of state.matches) {
        if (!jobIds.has(x.jobId)) { out.orphanMatches++; continue; }
        const r = m.run(x.id, x.jobId, x.trackKey, x.score ?? null, x.reasons == null ? null : JSON.stringify(x.reasons), x.status, x.sentAt ?? null, x.telegramMessageId ?? null);
        if (Number(r.changes) === 1) out.matches++;
      }
      const ru = this.db.prepare("INSERT INTO runs (company_id, started_at, ok, jobs_seen, jobs_new, error) VALUES (?, ?, ?, ?, ?, ?)");
      for (const x of state.runs.slice(-KEEP_RUNS)) {
        ru.run(x.companyId, x.startedAt, x.ok ? 1 : 0, x.jobsSeen, x.jobsNew, x.error ?? null);
        out.runs++;
      }
      return out;
    });
  }
}
