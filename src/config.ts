import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import type { Company, Track } from "./types.js";

export const ROOT = resolve(import.meta.dirname, "..");

// .env loader without a dependency (Node 25 has --env-file, but tsx/trigger paths differ).
export function loadEnv(file = resolve(ROOT, ".env")): void {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith("#")) continue;
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

export function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === "") throw new Error(`Missing env ${name}`);
  return v;
}

const TrackSchema = z.object({
  mode: z.enum(["active", "watch", "off"]).default("active"),
  titleRegex: z.array(z.string()).min(1),
  excludeRegex: z.array(z.string()).default([]),
  locations: z.array(z.string()).optional(),
  remoteOk: z.boolean().optional(),
  scoreThreshold: z.number().int().min(1).max(10).optional(),
  resumeText: z.string().nullable().optional(),
  dropCitizenOnly: z.boolean().optional(),
  description: z
    .object({
      groups: z.record(z.string(), z.array(z.string()).min(1)),
      require: z.array(z.string()).default([]),
      minGroups: z.number().int().min(1).default(2),
    })
    .optional(),
});

const TracksFileSchema = z.object({
  defaults: z
    .object({
      remoteOk: z.boolean().default(true),
      scoreThreshold: z.number().int().min(1).max(10).default(6),
      locations: z.array(z.string()).default([]),
      excludeRegex: z.array(z.string()).default([]),
      dropCitizenOnly: z.boolean().default(false),
    })
    .optional(),
  tracks: z.record(z.string(), TrackSchema),
});

export function loadTracksFile(file = resolve(ROOT, "config/tracks.yaml")): Track[] {
  const parsed = TracksFileSchema.parse(parse(readFileSync(file, "utf8")));
  const d = { remoteOk: true, scoreThreshold: 6, locations: [] as string[], excludeRegex: [] as string[], dropCitizenOnly: false, ...parsed.defaults };
  return Object.entries(parsed.tracks).map(([key, t]) => ({
    key,
    mode: t.mode,
    titleRegex: t.titleRegex,
    excludeRegex: [...d.excludeRegex, ...t.excludeRegex],
    locations: t.locations ?? d.locations,
    remoteOk: t.remoteOk ?? d.remoteOk,
    scoreThreshold: t.scoreThreshold ?? d.scoreThreshold,
    resumeText: t.resumeText ?? null,
    dropCitizenOnly: t.dropCitizenOnly ?? d.dropCitizenOnly,
    description: t.description,
  }));
}

const CompaniesFileSchema = z.object({
  companies: z.array(
    z.object({
      name: z.string(),
      ats: z.enum(["greenhouse", "lever", "ashby", "workday", "smartrecruiters", "site", "ibm", "deel"]),
      slug: z.string(),
      active: z.boolean().default(true),
    }),
  ),
});

/** Companies from config/companies.yaml. Slugs ending in "?" are unverified and skipped. */
export function loadCompaniesFile(file = resolve(ROOT, "config/companies.yaml")): Omit<Company, "id">[] {
  const parsed = CompaniesFileSchema.parse(parse(readFileSync(file, "utf8")));
  return parsed.companies
    .filter((c) => !c.slug.endsWith("?"))
    .map((c) => ({ name: c.name, ats: c.ats, slug: c.slug, active: c.active, source: "manual" as const }));
}

export function loadDefaultResume(): string | null {
  const f = resolve(ROOT, "config/resume.md");
  return existsSync(f) ? readFileSync(f, "utf8") : null;
}
