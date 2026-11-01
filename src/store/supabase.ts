import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Company, Job, Match, PollRun, RawJob, Track } from "../types.js";
import type { MatchRow, Store, UpsertResult } from "./types.js";
import { env } from "../config.js";

/* Row shapes (snake_case) */
interface CompanyRow { id: string; name: string; ats: Company["ats"]; slug: string; active: boolean; source: Company["source"] }
interface JobRow {
  id: string; company_id: string; external_id: string; title: string; location: string | null; remote: boolean | null;
  url: string; description: string | null; compensation: string | null; department: string | null; posted_at: string | null;
  first_seen_at: string; last_seen_at: string; closed_at: string | null;
}
interface TrackRow {
  key: string; mode: Track["mode"]; title_regex: string[]; exclude_regex: string[]; locations: string[]; remote_ok: boolean;
  score_threshold: number; resume_text: string | null;
}
interface MatchDbRow {
  id: string; job_id: string; user_id: string; track_key: string; score: number | null; reasons: Match["reasons"];
  status: Match["status"]; sent_at: string | null; telegram_message_id: number | null; jobs: JobRow & { companies: CompanyRow };
}

const toCompany = (r: CompanyRow): Company => ({ id: r.id, name: r.name, ats: r.ats, slug: r.slug, active: r.active, source: r.source });
const toJob = (r: JobRow): Job => ({
  id: r.id, companyId: r.company_id, externalId: r.external_id, title: r.title, location: r.location, remote: r.remote, url: r.url,
  description: r.description, compensation: r.compensation, department: r.department, postedAt: r.posted_at,
  firstSeenAt: r.first_seen_at, closedAt: r.closed_at,
});

function must<T>(res: { data: T | null; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data as T;
}

/** Single-user mode: all tracks/matches belong to the user identified by TELEGRAM_CHAT_ID (created on first use). */
export class SupabaseStore implements Store {
  private sb: SupabaseClient;
  private userId: string | null = null;

  constructor(private chatId = Number(env("TELEGRAM_CHAT_ID"))) {
    this.sb = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
  }

  private async user(): Promise<string> {
    if (this.userId) return this.userId;
    const found = must(await this.sb.from("users").select("id").eq("telegram_chat_id", this.chatId).maybeSingle(), "users.select") as { id: string } | null;
    if (found) return (this.userId = found.id);
    const created = must(await this.sb.from("users").insert({ telegram_chat_id: this.chatId }).select("id").single(), "users.insert") as unknown as { id: string };
    return (this.userId = created.id);
  }

  async listCompanies(activeOnly = true): Promise<Company[]> {
    let q = this.sb.from("companies").select("id,name,ats,slug,active,source").order("name");
    if (activeOnly) q = q.eq("active", true);
    return must(await q, "companies.select").map(toCompany);
  }

  async upsertCompany(c: Omit<Company, "id">): Promise<Company> {
    const row = must(
      await this.sb.from("companies").upsert({ name: c.name, ats: c.ats, slug: c.slug, active: c.active, source: c.source }, { onConflict: "ats,slug" }).select().single(),
      "companies.upsert",
    );
    return toCompany(row as unknown as CompanyRow);
  }

  async setCompanyPollResult(companyId: string, r: { ok: boolean; error?: string | null }): Promise<void> {
    must(await this.sb.from("companies").update({ last_polled_at: new Date().toISOString(), last_error: r.ok ? null : (r.error ?? "error") }).eq("id", companyId), "companies.update");
  }

  async upsertJobs(companyId: string, jobs: RawJob[]): Promise<UpsertResult> {
    const now = new Date().toISOString();
    const existing = must(await this.sb.from("jobs").select("id,external_id,closed_at").eq("company_id", companyId), "jobs.select") as Pick<JobRow, "id" | "external_id" | "closed_at">[];
    const byExt = new Map(existing.map((e) => [e.external_id, e]));
    const toInsert = jobs.filter((j) => !byExt.has(j.externalId));
    const toTouch = jobs.filter((j) => byExt.has(j.externalId)).map((j) => byExt.get(j.externalId)!.id);
    const seen = new Set(jobs.map((j) => j.externalId));
    const toClose = existing.filter((e) => !seen.has(e.external_id) && !e.closed_at).map((e) => e.id);

    let created: Job[] = [];
    if (toInsert.length) {
      const rows = toInsert.map((j) => ({
        company_id: companyId, external_id: j.externalId, title: j.title, location: j.location, remote: j.remote, url: j.url,
        description: j.description, compensation: j.compensation, department: j.department, posted_at: j.postedAt, first_seen_at: now, last_seen_at: now,
      }));
      created = (must(await this.sb.from("jobs").insert(rows).select(), "jobs.insert") as JobRow[]).map(toJob);
    }
    if (toTouch.length) must(await this.sb.from("jobs").update({ last_seen_at: now, closed_at: null }).in("id", toTouch), "jobs.touch");
    if (toClose.length) must(await this.sb.from("jobs").update({ closed_at: now }).in("id", toClose), "jobs.close");
    return { created, seen: jobs.length, closed: toClose.length, baseline: existing.length === 0 };
  }

  async getTracks(): Promise<Track[]> {
    const rows = must(await this.sb.from("tracks").select("key,mode,title_regex,exclude_regex,locations,remote_ok,score_threshold,resume_text").eq("user_id", await this.user()), "tracks.select") as TrackRow[];
    return rows.map((r) => ({ key: r.key, mode: r.mode, titleRegex: r.title_regex, excludeRegex: r.exclude_regex, locations: r.locations, remoteOk: r.remote_ok, scoreThreshold: r.score_threshold, resumeText: r.resume_text }));
  }

  /** Replace this user's tracks with the given list (used by `sync:config`). */
  async replaceTracks(tracks: Track[]): Promise<void> {
    const userId = await this.user();
    const rows = tracks.map((t) => ({ user_id: userId, key: t.key, mode: t.mode, title_regex: t.titleRegex, exclude_regex: t.excludeRegex, locations: t.locations, remote_ok: t.remoteOk, score_threshold: t.scoreThreshold, resume_text: t.resumeText, updated_at: new Date().toISOString() }));
    must(await this.sb.from("tracks").upsert(rows, { onConflict: "user_id,key" }), "tracks.upsert");
    must(await this.sb.from("tracks").delete().eq("user_id", userId).not("key", "in", `(${tracks.map((t) => `"${t.key}"`).join(",")})`), "tracks.prune");
  }

  async createMatches(rows: { jobId: string; trackKey: string; status: Match["status"] }[]): Promise<MatchRow[]> {
    if (!rows.length) return [];
    const userId = await this.user();
    const inserted = must(
      await this.sb.from("matches").upsert(rows.map((r) => ({ job_id: r.jobId, user_id: userId, track_key: r.trackKey, status: r.status })), { onConflict: "job_id,user_id", ignoreDuplicates: true }).select(MATCH_SELECT),
      "matches.insert",
    ) as unknown as MatchDbRow[];
    return inserted.map(toMatchRow);
  }

  async updateMatch(matchId: string, patch: Partial<Pick<MatchRow, "score" | "reasons" | "status" | "sentAt" | "telegramMessageId">>): Promise<void> {
    const row: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.score !== undefined) row.score = patch.score;
    if (patch.reasons !== undefined) row.reasons = patch.reasons;
    if (patch.status !== undefined) row.status = patch.status;
    if (patch.sentAt !== undefined) row.sent_at = patch.sentAt;
    if (patch.telegramMessageId !== undefined) row.telegram_message_id = patch.telegramMessageId;
    must(await this.sb.from("matches").update(row).eq("id", matchId), "matches.update");
  }

  async listMatches(opts: { status?: Match["status"][]; since?: string; limit?: number } = {}): Promise<MatchRow[]> {
    let q = this.sb.from("matches").select(MATCH_SELECT).eq("user_id", await this.user()).order("score", { ascending: false, nullsFirst: false }).order("created_at", { ascending: false }).limit(opts.limit ?? 100);
    if (opts.status) q = q.in("status", opts.status);
    if (opts.since) q = q.gte("created_at", opts.since);
    return (must(await q, "matches.select") as unknown as MatchDbRow[]).map(toMatchRow);
  }

  async logRun(run: PollRun): Promise<void> {
    must(await this.sb.from("poll_runs").insert({ company_id: run.companyId, started_at: run.startedAt, finished_at: new Date().toISOString(), ok: run.ok, jobs_seen: run.jobsSeen, jobs_new: run.jobsNew, error: run.error }), "poll_runs.insert");
  }
}

const MATCH_SELECT = "id,job_id,user_id,track_key,score,reasons,status,sent_at,telegram_message_id,jobs(*,companies(*))";
const toMatchRow = (r: MatchDbRow): MatchRow => ({
  id: r.id, jobId: r.job_id, trackKey: r.track_key, score: r.score, reasons: r.reasons, status: r.status, sentAt: r.sent_at,
  telegramMessageId: r.telegram_message_id, job: toJob(r.jobs), company: toCompany(r.jobs.companies),
});
