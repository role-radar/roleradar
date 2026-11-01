export type AtsType = "greenhouse" | "lever" | "ashby";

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
}

export interface PollRun {
  companyId: string;
  startedAt: string;
  ok: boolean;
  jobsSeen: number;
  jobsNew: number;
  error: string | null;
}
