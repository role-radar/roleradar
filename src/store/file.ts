import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { Company, Job, Match, PollRun, RawJob, Track } from "../types.js";
import type { LocalStore, MatchRow, UpsertResult } from "./types.js";
import { ROOT, loadCompaniesFile, loadTracksFile } from "../config.js";

interface State {
  companies: Company[];
  jobs: Job[];
  matches: (Match & { id: string; sentAt: string | null; telegramMessageId: number | null })[];
  runs: PollRun[];
}

/** JSON-file store for local development. Not for concurrent writers: the VPS uses SqliteStore (2026-12-24). */
export class FileStore implements LocalStore {
  private state: State;
  constructor(private file = resolve(ROOT, "data/state.json")) {
    mkdirSync(resolve(file, ".."), { recursive: true });
    // 2026-12-24: a deploy that brought back STORE=file started this store on a missing state.json next to the
    // SQLite database: an empty state would have made every board a silent baseline. Refuse instead.
    if (!existsSync(file) && existsSync(resolve(file, "..", "roleradar.db")))
      throw new Error("STORE=file, but data/roleradar.db exists and data/state.json does not: set STORE=sqlite in .env (the laptop copy, rsync deploys it)");
    this.state = existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as State)
      : { companies: [], jobs: [], matches: [], runs: [] };
    // config/companies.yaml is the source of truth: add new boards, refresh name/active on every start.
    let changed = false;
    for (const c of loadCompaniesFile()) {
      const id = `${c.ats}:${c.slug}`;
      const row = this.state.companies.find((x) => x.id === id);
      if (!row) { this.state.companies.push({ id, ...c }); changed = true; }
      else if (row.name !== c.name || row.active !== c.active) { Object.assign(row, { name: c.name, active: c.active }); changed = true; }
    }
    if (changed) this.save();
  }

  /** Jobs closed this long ago and never matched are dropped from the file. */
  private static readonly PURGE_AFTER_MS = 30 * 24 * 3600 * 1000;

  /**
   * Writes compact JSON. Descriptions are kept only for matched jobs (they feed the LLM score and
   * the digest); for everything else they are the bulk of the file and are dropped on disk. The
   * in-memory objects are left intact so a job created in this run can still be scored.
   */
  private save(): void {
    const matched = new Set(this.state.matches.map((m) => m.jobId));
    const cutoff = Date.now() - FileStore.PURGE_AFTER_MS;
    this.state.jobs = this.state.jobs.filter((j) => matched.has(j.id) || !j.closedAt || Date.parse(j.closedAt) > cutoff);
    const slim: State = {
      ...this.state,
      jobs: this.state.jobs.map((j) => (matched.has(j.id) || !j.description ? j : { ...j, description: null })),
    };
    // Per-process temp name: poll, bot and ssh CLI calls write this file, and a shared "state.json.tmp" let one
    // process rename another's half-written file (ENOENT on 2026-12-23).
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(slim));
    renameSync(tmp, this.file);
  }

  async listCompanies(activeOnly = true): Promise<Company[]> {
    return this.state.companies.filter((c) => !activeOnly || c.active);
  }

  async upsertCompany(c: Omit<Company, "id">): Promise<Company> {
    const id = `${c.ats}:${c.slug}`;
    let row = this.state.companies.find((x) => x.id === id);
    if (!row) {
      row = { id, ...c };
      this.state.companies.push(row);
    } else Object.assign(row, { name: c.name, active: c.active });
    this.save();
    return row;
  }

  async setCompanyPollResult(): Promise<void> {
    /* tracked via runs in the file store */
  }

  async upsertJobs(companyId: string, jobs: RawJob[]): Promise<UpsertResult> {
    const now = new Date().toISOString();
    const existing = new Map(this.state.jobs.filter((j) => j.companyId === companyId).map((j) => [j.externalId, j]));
    const baseline = existing.size === 0;
    const created: Job[] = [];
    const seenIds = new Set<string>();
    for (const r of jobs) {
      seenIds.add(r.externalId);
      const e = existing.get(r.externalId);
      if (e) {
        e.closedAt = null;
        Object.assign(e, { title: r.title, location: r.location, remote: r.remote, url: r.url, compensation: r.compensation });
      } else {
        const j: Job = { id: randomUUID(), companyId, firstSeenAt: now, closedAt: null, ...r };
        this.state.jobs.push(j);
        created.push(j);
      }
    }
    let closed = 0;
    for (const e of existing.values()) {
      if (!seenIds.has(e.externalId) && !e.closedAt) {
        e.closedAt = now;
        closed++;
      }
    }
    this.save();
    return { created, seen: jobs.length, closed, baseline };
  }

  async getTracks(): Promise<Track[]> {
    return loadTracksFile();
  }

  async createMatches(rows: { jobId: string; trackKey: string; status: Match["status"] }[]): Promise<MatchRow[]> {
    const out: MatchRow[] = [];
    for (const r of rows) {
      if (this.state.matches.some((m) => m.jobId === r.jobId)) continue; // one match per job
      const m = { id: randomUUID(), score: null, reasons: null, sentAt: null, telegramMessageId: null, ...r };
      this.state.matches.push(m);
      out.push(this.hydrate(m));
    }
    this.save();
    return out;
  }

  async updateMatch(matchId: string, patch: Partial<MatchRow>): Promise<void> {
    const m = this.state.matches.find((x) => x.id === matchId);
    if (!m) throw new Error(`match ${matchId} not found`);
    Object.assign(m, patch);
    this.save();
  }

  async listMatches(opts: { status?: Match["status"][]; since?: string; limit?: number } = {}): Promise<MatchRow[]> {
    return this.state.matches
      .filter((m) => !opts.status || opts.status.includes(m.status))
      .map((m) => this.hydrate(m))
      .filter((m) => !opts.since || m.job.firstSeenAt >= opts.since)
      .sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || b.job.firstSeenAt.localeCompare(a.job.firstSeenAt))
      .slice(0, opts.limit ?? 100);
  }

  async logRun(run: PollRun): Promise<void> {
    this.state.runs.push(run);
    if (this.state.runs.length > 3000) this.state.runs.splice(0, this.state.runs.length - 3000);
    this.save();
  }

  /**
   * Wide search (sweep inbox): store one posting of a board outside companies.yaml. The company is kept inactive
   * so the 15-minute poll does not read its board; only the matched posting is stored. Returns the stored job,
   * or null when it is already there.
   */
  async addDiscoveredJob(c: { name: string; ats: Company["ats"]; slug: string }, r: RawJob): Promise<{ company: Company; job: Job } | null> {
    const id = `${c.ats}:${c.slug}`;
    let company = this.state.companies.find((x) => x.id === id);
    if (!company) {
      company = { id, name: c.name, ats: c.ats, slug: c.slug, active: false, source: "discovery" };
      this.state.companies.push(company);
    }
    if (this.state.jobs.some((j) => j.companyId === id && j.externalId === r.externalId)) return null;
    const job: Job = { id: randomUUID(), companyId: id, firstSeenAt: new Date().toISOString(), closedAt: null, ...r };
    this.state.jobs.push(job);
    this.save();
    return { company, job };
  }

  /** Jobs here are live objects: changes are written with the next save. */
  async saveJob(): Promise<void> {}

  /** Open jobs of one company, as live objects (mutations are saved with the next write). For `backlog`. */
  openJobs(companyId: string): Job[] {
    return this.state.jobs.filter((j) => j.companyId === companyId && !j.closedAt);
  }

  /** The match for a job, if any (one match per job). For `backlog`. */
  matchForJob(jobId: string): MatchRow | null {
    const m = this.state.matches.find((x) => x.jobId === jobId);
    return m ? this.hydrate(m) : null;
  }

  private hydrate(m: State["matches"][number]): MatchRow {
    const job = this.state.jobs.find((j) => j.id === m.jobId)!;
    const company = this.state.companies.find((c) => c.id === job.companyId)!;
    return { ...m, job, company };
  }
}
