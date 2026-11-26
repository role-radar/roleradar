<p align="center"><img src="brand/export/readme-banner-1600x400.png" alt="RoleRadar" width="800"></p>

# RoleRadar

**A radar for roles.** Watches company job boards, notices new postings within minutes, scores them against your resume and pings you only when something is worth a look. https://roleradar.work

Brand and design system: [brand/BRAND.md](brand/BRAND.md). Product storyboard and roadmap: [docs/STORYBOARD.md](docs/STORYBOARD.md).

## What it does

Watches company job boards (Greenhouse, Lever, Ashby public APIs), notices new postings within minutes,
filters them by role **tracks**, scores fit against a resume with an LLM, and pushes matches to Telegram
with Prepare package / Applied / Skip buttons (Applied and Skip can be undone). "Prepare package" queues the posting for an external worker
(`npm run cli -- prep`) that builds a tailored application package; nothing is ever submitted automatically. Single user today, multi-user schema from day one.

```
companies ─► poll (every 15 min) ─► jobs (diff by external id)
                                        │ new
tracks ─► regex filter ─► LLM score ─► matches ─► Telegram
discovery (daily, backlog) ─► new companies
```

## Quick start (local, no accounts)

```bash
npm i
cp .env.example .env            # STORE=file is the default
npm run cli -- adapter greenhouse cloudflare      # fetch one board
npm run probe -- "Paperless Parts" "Ramp"         # find boards by company name
npm run cli -- filter lever softdocs              # see which tracks a board's jobs hit
npm run poll -- --dry --no-score                  # one cycle, state in ./data, no Telegram, no LLM
npm run cli -- matches watched                    # what the boards already had (baseline)
```

The first poll of a company stores its open postings as a **baseline** and does not alert on them
(they are saved as `watched` matches). Alerts start from the second poll.

## Production (trigger.dev + Supabase)

1. Supabase: create a project, run `supabase/migrations/0001_init.sql` (SQL editor or `supabase db push`).
2. `.env`: `STORE=supabase`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, and `OPENROUTER_API_KEY` or `ANTHROPIC_API_KEY` for scoring. For a plain VPS without Supabase see `deploy/README.md`.
3. `npm run sync:config` pushes `config/tracks.yaml` and `config/companies.yaml` into the DB.
4. `npx trigger.dev login`, create a project, put its ref into `TRIGGER_PROJECT_REF`, set the same env vars in the
   trigger.dev dashboard, then `npx trigger.dev deploy`. Tasks: `poll-boards` (*/15 min), `daily-digest` (08:00 Belgrade).
5. Buttons: run `npm run bot` locally (long polling) or wire the Telegram webhook to the `telegram-update` task.

## Config

- `config/tracks.yaml`: role tracks. `mode: active` sends, `watch` collects silently (weekly/daily digest), `off` ignores.
  Regexes are case-insensitive and run against the title; `excludeRegex` also sees the location.
- `config/companies.yaml`: boards to poll. Slugs ending in `?` are skipped until verified with `npm run probe`.
- `config/sites.yaml`: profiles for custom careers sites of large employers (no standard ATS), used as `ats: site, slug: <profile>`. Postings come from the list page; descriptions from the posting's schema.org JobPosting JSON-LD. Check a new profile with `npm run cli -- adapter site <profile>`. Sites behind a bot check: `browser: true` (browser User-Agent) or `render: true` (headless Chromium, `src/ats/browser.ts`). IBM has its own adapter (`ats: ibm`): list from the public search API, details through the browser.
- `config/resume.md` (git-ignored): resume text the scorer compares postings against.

## Layout

- `src/ats/` adapters + `parseAtsUrl`; `src/filter.ts` track matching; `src/core/poll.ts` cycle; `src/core/score.ts` LLM;
  `src/store/` file + Supabase stores behind one interface; `src/notify/telegram.ts`; `src/bot.ts` button/command handler;
  `src/trigger/` scheduled tasks; `supabase/migrations/` schema.
