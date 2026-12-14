export type AtsType = "greenhouse" | "lever" | "ashby" | "workday" | "smartrecruiters" | "site" | "ibm" | "deel";

export interface Company {
  id: string; // uuid in Supabase; `${ats}:${slug}` in file store
  name: string;
  ats: AtsType;
  slug: string;
  active: boolean;
  source: "manual" | "discovery";
}

/** A posting as returned by an ATS adapter, normalised. */
export interface RawJob {
  externalId: string;
  title: string;
  location: string | null;
  remote: boolean | null; // null = adapter cannot tell
  url: string;
  description: string | null; // plain text
  postedAt: string | null; // ISO 8601
  department: string | null;
  compensation: string | null; // free text, when the ATS exposes it
}

export interface Job extends RawJob {
  id: string;
  companyId: string;
  firstSeenAt: string;
  closedAt: string | null;
}

export type TrackMode = "active" | "watch" | "off";

export interface Track {
  key: string;
  mode: TrackMode;
  titleRegex: string[]; // any match => candidate
  excludeRegex: string[]; // any match => drop
  locations: string[]; // case-insensitive substrings; empty = any
  remoteOk: boolean; // remote postings pass regardless of `locations`
  scoreThreshold: number; // 1..10, matches below are stored but not sent
  resumeText: string | null; // used by the scorer; falls back to the default resume
  dropCitizenOnly?: boolean; // drop postings that require U.S. citizenship or a security clearance (file store only)
  /**
   * Skills match: the posting's description must hit these keyword groups (a title outside every track can still fit).
   * Tracks with this set are matched only when the description is known and never trigger a details fetch.
   */
  description?: DescriptionRules;
}

export interface DescriptionRules {
  groups: Record<string, string[]>; // group name -> case-insensitive regexes; a group counts once however many hit
  require: string[]; // groups that must all hit
  minGroups: number; // at least this many distinct groups hit (required ones included)
}

export interface Match {
  jobId: string;
  trackKey: string;
  score: number | null;
  reasons: { fit: string[]; gaps: string[] } | null;
  status: "new" | "sent" | "applied" | "skipped" | "watched";
}

export interface AtsAdapter {
  type: AtsType;
  boardUrl(slug: string): string;
  fetchJobs(slug: string): Promise<RawJob[]>;
  /**
   * Boards whose list endpoint has no description (Workday, SmartRecruiters) fetch one posting here.
   * Called lazily, only for jobs whose title already matches a track. Returns the job with description,
   * full location and canonical URL filled in.
   */
  fetchDetails?(slug: string, job: RawJob): Promise<RawJob>;
}

export interface PollRun {
  companyId: string;
  startedAt: string;
  ok: boolean;
  jobsSeen: number;
  jobsNew: number;
  error: string | null;
}
