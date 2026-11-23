import type { MatchRow, Store } from "../store/types.js";
import type { AtsType, Company, Job, RawJob } from "../types.js";
import { getAdapter, parseAtsUrl } from "../ats/index.js";
import { fetchJson } from "../ats/http.js";
import { enrichJob } from "../core/enrich.js";
import type { PrepItem } from "./queue.js";

/**
 * Opportunity envelope, version 1: the job-record shape the Job Hunt Skills state layer accepts
 * (`source.kind: record`). The posting is untrusted data; this only carries it.
 */
export interface Envelope {
  envelope_version: 1;
  source: { kind: "record" | "url"; name: string; url: string; external_id?: string };
  observed_at: string;
  fetched_at?: string;
  source_updated_at?: string | null;
  company?: string | null;
  role?: string | null;
  location?: string | null;
  work_model?: string | null;
  compensation?: string | null;
  provenance: string;
  posting_text?: string;
  extensions: { roleradar: Record<string, unknown> };
}

/** Identify a posting from its URL: the ATS-specific id if the URL carries one. */
function externalIdFromUrl(url: string): string | null {
  try {
    const u = new URL(url);
    const gh = u.searchParams.get("gh_jid");
    if (gh) return gh;
    const parts = u.pathname.split("/").filter(Boolean).filter((p) => p !== "apply" && p !== "application");
    return parts.at(-1) ?? null;
  } catch {
    return null;
  }
}

/** Greenhouse publishes the application form questions; other boards do not have a public API for them. */
async function greenhouseQuestions(slug: string, jobId: string): Promise<unknown[] | null> {
  try {
    const r = await fetchJson<{ questions?: { label: string; required: boolean; fields?: { type: string; values?: { label: string }[] }[] }[] }>(
      `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs/${encodeURIComponent(jobId)}?questions=true`,
      20_000,
    );
    return (r.questions ?? []).map((q) => ({
      label: q.label,
      required: q.required,
      type: q.fields?.[0]?.type ?? null,
      options: q.fields?.[0]?.values?.map((v) => v.label).slice(0, 30) ?? [],
    }));
  } catch {
    return null;
  }
}

function build(job: Pick<Job, "title" | "location" | "remote" | "url" | "description" | "postedAt" | "compensation" | "externalId" | "department">,
  company: { name: string; ats: AtsType; slug: string }, extra: Record<string, unknown>): Envelope {
  const now = new Date().toISOString();
  return {
    envelope_version: 1,
    source: { kind: "record", name: `RoleRadar (${company.ats} public job board API)`, url: job.url, external_id: job.externalId },
    observed_at: now,
    fetched_at: now,
    source_updated_at: job.postedAt,
    company: company.name,
    role: job.title,
    location: job.location,
    // The boards expose a remote flag, not the posting's own wording; null when the board does not say.
    work_model: job.remote === true ? "Remote (board flag)" : null,
    compensation: job.compensation,
    provenance: `RoleRadar record from the ${company.ats} board "${company.slug}"; the user asked for an application package from Telegram.`,
    ...(job.description ? { posting_text: `${job.title}\n\n${job.description}` } : {}),
    extensions: { roleradar: { ats: company.ats, board: company.slug, department: job.department, ...extra } },
  };
}

/**
 * Everything the laptop worker needs for one queue item: the posting as an envelope, plus RoleRadar's own
 * score and form questions when available. A URL that RoleRadar has never seen is fetched from its board.
 */
export async function envelopeFor(store: Store, item: PrepItem): Promise<Envelope> {
  const matches = await store.listMatches({ limit: 100_000 });
  const ext = externalIdFromUrl(item.url);
  const m: MatchRow | undefined =
    matches.find((x) => x.id === item.matchId) ??
    matches.find((x) => x.job.url === item.url) ??
    (ext ? matches.find((x) => x.job.externalId === ext) : undefined);

  let job: RawJob | null = m?.job ?? null;
  let company: Pick<Company, "name" | "ats" | "slug"> | null = m?.company ?? null;
  const ats = company ?? parseAtsUrl(item.url);

  // Matched jobs keep their description in the store; for anything else ask the board itself.
  if (ats && (!job || !job.description)) {
    try {
      const jobs = await getAdapter(ats.ats).fetchJobs(ats.slug);
      const fresh = jobs.find((j) => j.url === item.url || (ext && j.externalId === ext) || (job && j.externalId === job.externalId));
      if (fresh) {
        await enrichJob(ats, fresh);
        job = fresh;
        const known = (await store.listCompanies(false)).find((c) => c.ats === ats.ats && c.slug === ats.slug);
        company ??= { name: known?.name ?? ats.slug, ats: ats.ats, slug: ats.slug };
      }
    } catch { /* board unreachable: fall through to a URL-only envelope */ }
  }

  if (!job || !company) {
    return {
      envelope_version: 1,
      source: { kind: "url", name: "Posting link sent to RoleRadar", url: item.url },
      observed_at: new Date().toISOString(),
      provenance: "Only the link is known: RoleRadar could not read this posting from a supported board.",
      extensions: { roleradar: { note: "posting_text missing: open the link" } },
    };
  }

  const extra: Record<string, unknown> = {};
  if (m) Object.assign(extra, { track: m.trackKey, score: m.score, fit: m.reasons?.fit ?? [], gaps: m.reasons?.gaps ?? [], first_seen_at: m.job.firstSeenAt });
  if (company.ats === "greenhouse") extra.form_questions = await greenhouseQuestions(company.slug, job.externalId);
  return build(job, company, extra);
}
