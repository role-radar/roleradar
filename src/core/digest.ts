import type { Store } from "../store/types.js";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * What accumulated in the last `hours`: sent/new matches with scores and links first, then counters.
 * Used by the morning digest timer, the `digest` CLI command and the bot's /recent.
 */
export async function buildDigest(store: Store, hours = 24, limit = 15): Promise<string> {
  const since = new Date(Date.now() - hours * 3600 * 1000).toISOString();
  const recent = await store.listMatches({ since, limit: 1000 });
  const companies = await store.listCompanies(true);
  const by = (s: string) => recent.filter((m) => m.status === s).length;
  const shown = recent
    .filter((m) => m.status !== "watched")
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || b.job.firstSeenAt.localeCompare(a.job.firstSeenAt));
  const lines = [
    `<b>Last ${hours}h</b> · ${companies.length} boards · ${recent.length} matches`,
    `sent ${by("sent")} · below threshold ${by("new")} · applied ${by("applied")} · skipped ${by("skipped")} · watch-only ${by("watched")}`,
  ];
  if (shown.length) {
    lines.push("");
    for (const m of shown.slice(0, limit)) {
      const score = m.score != null ? `${m.score}/10` : "–";
      const flag = m.status === "applied" ? "✅ " : m.status === "skipped" ? "⏭ " : "";
      lines.push(`${flag}<b>${score}</b> ${esc(m.company.name)}: <a href="${esc(m.job.url)}">${esc(m.job.title)}</a> · ${esc(m.job.location ?? "?")} · ${esc(m.trackKey)}`);
    }
    if (shown.length > limit) lines.push(`… and ${shown.length - limit} more (/recent ${hours} 50)`);
  } else lines.push("", "No new postings on the active tracks in this window.");
  return lines.join("\n");
}
