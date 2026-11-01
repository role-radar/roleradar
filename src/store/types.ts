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
}
