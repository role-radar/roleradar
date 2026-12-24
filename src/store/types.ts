import type { Company, Job, Match, PollRun, RawJob, Track } from "../types.js";

export interface UpsertResult {
  created: Job[];
  seen: number;
  closed: number;
  /** true when the company had no stored jobs before this call: everything is "new" only technically */
  baseline: boolean;
}

export interface MatchRow extends Match {
  id: string;
  job: Job;
  company: Company;
  sentAt: string | null;
  telegramMessageId: number | null;
}

export interface Store {
  listCompanies(activeOnly?: boolean): Promise<Company[]>;
  upsertCompany(c: Omit<Company, "id">): Promise<Company>;
  setCompanyPollResult(companyId: string, r: { ok: boolean; error?: string | null }): Promise<void>;
  /** Insert unseen jobs, refresh last_seen, close jobs missing from `jobs`. */
  upsertJobs(companyId: string, jobs: RawJob[]): Promise<UpsertResult>;
  getTracks(): Promise<Track[]>;
  createMatches(rows: { jobId: string; trackKey: string; status: Match["status"] }[]): Promise<MatchRow[]>;
  updateMatch(matchId: string, patch: Partial<Pick<MatchRow, "score" | "reasons" | "status" | "sentAt" | "telegramMessageId">>): Promise<void>;
  listMatches(opts?: { status?: Match["status"][]; since?: string; limit?: number }): Promise<MatchRow[]>;
  logRun(run: PollRun): Promise<void>;
  /** Persist details filled in after upsert (Workday / SmartRecruiters descriptions, full location, canonical URL). */
  saveJob?(job: Job): Promise<void>;
}

/**
 * Stores on the VPS disk (JSON file, SQLite): they also hold the wide-search postings and serve `backlog`.
 * Jobs from `openJobs` must be passed to `saveJob` after changing them.
 */
export interface LocalStore extends Store {
  addDiscoveredJob(c: { name: string; ats: Company["ats"]; slug: string }, r: RawJob): Promise<{ company: Company; job: Job } | null>;
  openJobs(companyId: string): Job[];
  matchForJob(jobId: string): MatchRow | null;
  saveJob(job: Job): Promise<void>;
}

export function isLocalStore(s: Store): s is LocalStore {
  return typeof (s as Partial<LocalStore>).addDiscoveredJob === "function";
}
