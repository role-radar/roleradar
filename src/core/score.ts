import type { Company, Job, Track } from "../types.js";
import { loadDefaultResume } from "../config.js";

export interface Score {
  score: number;
  fit: string[];
  gaps: string[];
  titleNormalized: string;
}

/** Which LLM backend scores postings: OpenRouter (any OpenAI-compatible model) or Anthropic directly. */
function provider(): { kind: "openrouter" | "anthropic"; key: string; model: string } | null {
  if (process.env.OPENROUTER_API_KEY)
    return { kind: "openrouter", key: process.env.OPENROUTER_API_KEY, model: process.env.SCORING_MODEL ?? "qwen/qwen3.7-plus" };
  if (process.env.ANTHROPIC_API_KEY)
    return { kind: "anthropic", key: process.env.ANTHROPIC_API_KEY, model: process.env.SCORING_MODEL ?? "claude-haiku-5-5" };
  return null;
}

export function scoringEnabled(): boolean {
  return provider() !== null;
}

async function complete(prompt: string): Promise<string> {
  const p = provider();
  if (!p) throw new Error("no scoring provider configured");
  if (p.kind === "openrouter") {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        authorization: `Bearer ${p.key}`,
        "content-type": "application/json",
        "http-referer": "https://roleradar.work",
        "x-title": "RoleRadar",
      },
      body: JSON.stringify({
        model: p.model,
        max_tokens: 1500,
        temperature: 0,
        // Thinking models (GLM, Qwen) can burn the whole budget on reasoning and return empty content;
        // cap the thinking and keep it out of the response. Some endpoints refuse to disable it entirely.
        reasoning: { max_tokens: 500, exclude: true },
        response_format: { type: "json_object" },
        messages: [{ role: "user", content: prompt }],
      }),
    });
    if (!res.ok) throw new Error(`openrouter ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = (await res.json()) as { choices: { message: { content: string | null } }[] };
    return data.choices?.[0]?.message?.content ?? "";
  }
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": p.key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: p.model, max_tokens: 800, temperature: 0, messages: [{ role: "user", content: prompt }] }),
  });
  if (!res.ok) throw new Error(`anthropic ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = (await res.json()) as { content: { type: string; text?: string }[] };
  return data.content.find((c) => c.type === "text")?.text ?? "";
}

/**
 * LLM fit score (1–10) against the track's resume. Returns null when no provider is configured
 * or the call fails; the caller then treats the match as unscored.
 */
export async function scoreMatch(job: Job, company: Company, track: Track): Promise<Score | null> {
  const resume = track.resumeText ?? loadDefaultResume();
  if (!scoringEnabled() || !resume) return null;
  const description = (job.description ?? "").slice(0, 12_000);
  // Everything about the candidate lives in the resume (config/resume.md), not here: its "Screening facts" block
  // settles work authorization, location, degree, domains and coding (2026-12-24, after false gaps such as
  // "no CS degree", "no banking experience" and "work authorization unclear" from facts the prompt did not carry).
  const prompt = `You are screening job postings for one specific candidate, described in the resume below. Be honest and realistic, neither generous nor harsh. If the resume has a "Screening facts" section, it is authoritative: never list a gap that it contradicts. Rate how likely this candidate passes the resume screen AND the first technical conversation for this posting.

Return ONLY a single JSON object, no markdown, no commentary: {"score": 1-10, "fit": ["<=12 words", ...max 3], "gaps": ["<=12 words", ...max 3], "title_normalized": "<short role family>"}.
Scale: 9-10 = near-perfect match, 7-8 = strong, 5-6 = plausible with a good story, 3-4 = long shot, 1-2 = wrong role.

<resume>
${resume}
</resume>

<posting company="${company.name}" title="${job.title}" location="${job.location ?? ""}">
${description}
</posting>`;

  let text = "";
  try {
    text = await complete(prompt);
    const json = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as {
      score: number; fit: string[]; gaps: string[]; title_normalized: string;
    };
    // "7/10" or "high" would give NaN, and a NaN score fails every threshold check silently.
    const raw = typeof json.score === "string" ? parseFloat(json.score) : Number(json.score);
    if (!Number.isFinite(raw)) throw new Error(`score is not a number: ${JSON.stringify(json.score)}`);
    const score = Math.min(10, Math.max(1, Math.round(raw)));
    const list = (x: unknown) => (Array.isArray(x) ? x.map(String) : []);
    return { score, fit: list(json.fit), gaps: list(json.gaps), titleNormalized: json.title_normalized ?? job.title };
  } catch (e) {
    console.error(`[score] ${company.name} / ${job.title}: ${e instanceof Error ? e.message : e}; raw(${text.length}): ${text.slice(0, 300).replace(/\n/g, " ")}`);
    return null;
  }
}
