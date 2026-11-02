# RoleRadar strategy (v1, 2026-11-02)

Status: draft for Danil's decision. Everything here is a hypothesis until a real user confirms it. Time budget for the product is 5–10 h/week until the US move; the day job and interview prep come first.

## 1. Who it is for, and what they do today

**ICP (first):** people hunting a specific kind of role at tech/SaaS companies in the US — implementation, solutions, customer engineering, support L2/L3, onboarding, TPM — who already know which 20–50 companies they want and are tired of checking career pages by hand.

**Wedge community (launch):** newcomers to the US — green-card holders, DV winners, spouses on work authorisation — who are doing that hunt for the first time, often in a second language, and need to know which postings are actually open to them.

**What they use today:** LinkedIn and Indeed alerts (keyword-based, noisy, hours or days late), bookmarked career pages checked by hand, Telegram/Facebook immigrant groups where jobs are forwarded, trackers like Huntr/Teal/Simplify (they track applications, they do not watch boards), alert tools like Scoutify (alerts on big-tech postings, no fit score, no company list of your own). And doing nothing: applying to whatever shows up.

## 2. What is true about RoleRadar that the alternatives cannot easily say

| Attribute | Value to the user | Can LinkedIn / Indeed / Scoutify say it? |
|---|---|---|
| Watches **your** list of companies via their ATS APIs, every 15 min | You hear first, and only about companies you chose | Partly (Scoutify: fixed big-tech list) |
| Scores each posting **against your resume** with reasons | You skip the 80% that are not for you without reading them | No |
| Quiet by design: threshold, watch-mode tracks, daily digest | No notification fatigue | No |
| Flags US-authorisation requirements (citizenship, clearance, "no sponsorship") | Newcomers know instantly whether to bother | No (planned, not built) |
| Open source, self-hostable, your resume never leaves your own stack | Trust for people sending their resume to a tool | No |
| Works in English, Spanish, Russian | Immigrant communities can use it in their language | No (planned) |

Table stakes (mention, do not lead): Telegram delivery, Applied/Skip buttons, stats.

## 3. Positioning statement

**Recommended:**
For people hunting a specific kind of role at tech companies in the US, RoleRadar is a **company watchlist with a fit score** that, unlike keyword alerts on LinkedIn and Indeed, tells you within minutes when one of *your* companies posts a role that fits *your* resume, and stays quiet otherwise.

Runner-ups, rejected for now:
- *"A job radar for newcomers to the US"* — authentic (founder story) and multilingual, but it narrows the market to immigrants and makes Americans assume it is not for them. Keep it as the launch community and a feature set, not the category.
- *"The job search tool for Spanish-speaking Americans"* — language is not the problem these users have; their problem is the same noisy alerts. Also, the data source (Greenhouse/Lever/Ashby) is tech companies, which is a poor match for the bulk of the Spanish-speaking job market (hourly, trades, healthcare). Bilingual UI is a feature, not a position.

## 4. Messaging hierarchy

Headline: **Know first when the companies you want post the role you fit.**

Pillars and proof:
1. **Your companies, not the whole internet.** Proof: the companies.yaml list, "add a company in 10 seconds", a demo of probe finding a board.
2. **A score with reasons, against your resume.** Proof: a real Telegram card with score and one-line why (anonymised). Later: hand-labelled evaluation set recall numbers.
3. **Quiet.** Proof: "N postings seen this week, M sent" from /stats. Later: a user quote.

Newcomer layer (secondary): "Flags citizenship / clearance / no-sponsorship requirements" and "English · Español · Русский". Honest flag: the authorisation filter is not built yet; do not promise it on the page until it exists.

## 5. Channels and motion

Pick two:
- **LinkedIn, Danil's own profile.** Fit: the ICP lives there, and the product story is the same as the personal story (relocating, hunting implementation roles, built a radar). Build-in-public posts, one per week, with real screenshots.
- **Immigrant communities on Telegram and Facebook**, Russian-speaking US groups first (already in them), Spanish-speaking groups second (needs a native-speaking helper). Fit: the wedge community, high trust, zero ad spend.

Deliberately not doing now: TikTok, YouTube Shorts, Instagram, a Facebook page with content, paid ads. Reserve the handles (`roleradar` / `roleradar.work`) and leave them empty. Video takes hours per piece and the product has nothing to show yet that beats a screenshot.

Motion: **self-serve, open core.** Free to self-host forever; a hosted version with a small monthly price (hypothesis: $5–9) only if the waitlist says so. No sales, no demos.

## 6. First experiment (two weeks after the landing is live)

- Post the landing in 3 Russian-speaking US immigrant groups and on LinkedIn; one post each, no spam.
- Metric: emails to `info@roleradar.work` asking for early access, plus GitHub stars.
- Bar: **20 early-access requests** → build multi-user hosted version and the authorisation filter. Under 10 → RoleRadar stays a personal tool and a portfolio case; keep shipping reliability only.

## 7. Killer feature candidates (pick one after the experiment)

1. **US-authorisation filter** for newcomers: parse "citizenship required", "clearance", "no sponsorship", "must be authorised", flag or drop. Cheap (regex + LLM), unique, on-story.
2. **Board discovery by niche**: "give me every company in Tampa using Greenhouse that hires implementation roles" — the probe script, productised.
3. **First-15-minutes alert** as the headline promise, with the Telegram card including a one-tap "Apply" link.

## 8. Languages

English is the product language. Spanish and Russian are UI/landing translations because the launch communities speak them, and because it is cheap. Do not translate the GitHub repo or docs.
