import { getAdapter } from "../ats/index.js";
import type { Company, RawJob } from "../types.js";

/**
 * Fill description, full location and canonical URL for boards whose list has no description
 * (Workday, SmartRecruiters). Mutates `job` in place so the store keeps the details. Errors are swallowed:
 * a job without details is still matched on title and location.
 */
export async function enrichJob(company: Pick<Company, "ats" | "slug">, job: RawJob): Promise<void> {
  if (job.description) return;
  const adapter = getAdapter(company.ats);
  if (!adapter.fetchDetails) return;
  try {
    const d = await adapter.fetchDetails(company.slug, job);
    Object.assign(job, { location: d.location, remote: d.remote, description: d.description, postedAt: d.postedAt, url: d.url });
  } catch {
    /* posting gone or board throttling: keep what the list gave */
  }
}
