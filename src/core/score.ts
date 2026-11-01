import type { Company, Job, Track } from "../types.js";
import { loadDefaultResume } from "../config.js";

export interface Score {
  score: number;
  fit: string[];
  gaps: string[];
  titleNormalized: string;
}

/**
 * LLM fit score (1–10) against the track's resume. Uses the Anthropic Messages API directly
 * to avoid a dependency; returns null when the key is missing or the call fails.
 */
export async function scoreMatch(job: Job, company: Company, track: Track): Promise<Score | null> {
  const key = process.env.ANTHROPIC_API_KEY;
  const resume = track.resumeText ?? loadDefaultResume();
  if (!key || !resume) return null;
  const model = process.env.SCORING_MODEL ?? "claude-haiku-5-5";
  const description = (job.description ?? "").slice(0, 12_000);
  const prompt = `You are screening job postings for one specific candidate. Be strict and honest: the candidate has NO own production coding experience (builds with AI assistance), strong 2011–2021 enterprise L3 operations/middleware background, and recent implementation/automation work at a small US startup. Rate how likely this candidate passes the resume screen AND the first technical conversation for this posting.

Return ONLY JSON: {"score": 1-10, "fit": ["<=12 words", ...max 3], "gaps": ["<=12 words", ...max 3], "title_normalized": "<short role family>"}.
Scale: 9-10 = near-perfect match, 7-8 = strong, 5-6 = plausible with a good story, 3-4 = long shot, 1-2 = wrong role.

<resume>
${resume}
</resume>

<posting company="${company.name}" title="${job.title}" location="${job.location ?? ""}">
${description}
</posting>`;

  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model, max_tokens: 400, temperature: 0, messages: [{ role: "user", content: prompt }] }),
    });
    if (!res.ok) throw new Error(`anthropic ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = (await res.json()) as { content: { type: string; text?: string }[] };
    const text = data.content.find((c) => c.type === "text")?.text ?? "";
    const json = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as {
      score: number; fit: string[]; gaps: string[]; title_normalized: string;
    };
    const score = Math.min(10, Math.max(1, Math.round(Number(json.score))));
    return { score, fit: json.fit ?? [], gaps: json.gaps ?? [], titleNormalized: json.title_normalized ?? job.title };
  } catch (e) {
    console.error(`[score] ${company.name} / ${job.title}: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}
