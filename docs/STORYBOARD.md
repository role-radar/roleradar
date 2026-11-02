# RoleRadar storyboard

How the product feels frame by frame, and what exists today versus what is next. Code references point at the current MVP.

## Frames

**1. Setup, once.** The user writes down what they want in two files: `config/tracks.yaml` (role tracks as title regexes, locations, exclusions, a score threshold) and `config/companies.yaml` (companies whose boards to watch). A resume text in `config/resume.md` (git-ignored) is what postings are compared against. Nothing else to configure.

**2. Baseline, silently.** The first poll of a company stores every open posting as `watched` and sends nothing. The user is not flooded with 1,900 old jobs on day one. (`src/core/poll.ts`)

**3. Watching, every 15 minutes.** Greenhouse, Lever and Ashby public APIs are polled with a polite user agent. New postings are diffed by external id. (`src/ats/*`, `src/trigger/poll.ts`)

**4. The sieve.** Each new posting passes the track filter: title regex, location allow-list, exclusions for seniority and non-US geography. Most postings stop here at zero cost. (`src/filter.ts`)

**5. The judgement.** Survivors are scored 1–10 against the resume by an LLM (Haiku by default). Score, reasons and the model used are stored with the match. (`src/core/score.ts`)

**6. The signal.** A posting at or above the threshold lands in Telegram as one card: company, title, location, score, one-line why, link. Two buttons: **Applied** / **Skip**. (`src/notify/telegram.ts`, `src/bot.ts`)

**7. The quiet days.** Tracks in `watch` mode never ping; they accumulate into a daily digest at 08:00. `/stats` and `/recent` answer "what has the radar seen lately".

**8. Growing the map.** A daily discovery task (backlog) finds new companies worth watching; `npm run probe` verifies which ATS a company uses.

## What is true today (2026-11-02)

- Single user in practice, multi-user schema from day one (Supabase migration `0001_init.sql`).
- Stores: file (local) and Supabase, behind one interface.
- Delivery: Telegram only.
- Scoring: Anthropic Haiku, prompt contains the candidate profile inline.
- Hosting: trigger.dev scheduled tasks.

## Next (ordered)

1. **Reliability before features.** Pending-delivery queue so a failed Telegram send is retried on the next cycle; schema validation of the LLM JSON; an explicit `unscored` status instead of `null` passing the threshold; token and cost accounting per cycle with a daily budget cap.
2. **Profile out of the prompt.** Candidate profile becomes user data with a version; scores are stored with profile version + model so re-scoring is possible.
3. **Separate collect / score / deliver.** Collect postings once for everyone, score per user, deliver from a queue. This is what makes multi-user cheap.
4. **Evaluation set.** 50–100 hand-labelled postings (fit / borderline / no) to compare models on recall of good roles, not on price.
5. **A face.** `roleradar.work`: landing page with the mark, a short explainer, and a sign-up for the hosted version. Case study on dmakarov.com.

## Non-goals for now

Auto-applying, scraping LinkedIn, resume rewriting, a mobile app. The product is a radar, not an applicant.
