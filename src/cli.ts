#!/usr/bin/env tsx
import { ROOT, loadEnv, loadTracksFile, loadCompaniesFile } from "./config.js";
import { getAdapter } from "./ats/index.js";
import { matchTracks, titleCandidate } from "./filter.js";
import { enrichJob } from "./core/enrich.js";
import { runBacklog } from "./core/backlog.js";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { isLocalStore, makeStore, SqliteStore, SupabaseStore } from "./store/index.js";
import { runCycle } from "./core/poll.js";
import { probe } from "./probe.js";
import { Telegram, formatMatch, keyboardFor } from "./notify/telegram.js";
import { prepLabel, runBot } from "./bot.js";
import { buildDigest } from "./core/digest.js";
import { scoreMatch, scoringEnabled } from "./core/score.js";
import { claimPrep, enqueuePrep, failPrep, finishPrep, listPrep, releasePrep, retryPrep, setPrepReadyMessage, type PrepItem, type PrepResult } from "./prep/queue.js";
import { envelopeFor } from "./prep/envelope.js";
import { discover, loadBoards } from "./discover/boards.js";
import { runSweep } from "./discover/sweep.js";
import { inboxSize } from "./discover/inbox.js";

loadEnv();
const [cmd, ...args] = process.argv.slice(2);

const help = `roleradar
  adapter <ats> <slug>                      fetch a board and print a summary (ats: greenhouse|lever|ashby|workday|smartrecruiters|site|ibm|deel; site slug = profile in config/sites.yaml)
  probe <company name | ATS url> [...]      find the ATS board(s) for a company
  filter <ats> <slug>                       fetch a board and show which tracks each job hits
  poll [--dry] [--no-score]                 one polling cycle (dry = no Telegram)
  matches [status,...]                      list stored matches (default: new,sent)
  digest [hours] [--dry]                    what accumulated in the last N hours (default 24); sends to Telegram unless --dry
  backlog [--dry] [--alert-min=8] [--alerts=15] [--max-age-days=N]
                                            one-off: match every open job under the current tracks, score the unscored,
                                            send the best as alerts and the rest as one summary (file store; stop poll + bot first)
  discover [--dry]                          wide search: refresh data/boards.json from the public board lists
  sweep [--dry] [--all] [--no-score]        wide search: read this run's slice of boards, match, score (daily cap),
                                            hand passing postings to the poll (data/sweep-inbox.json)
  boards                                    wide search: board list, warm/cold/dead counts, inbox size
  bot                                       long-poll Telegram for button presses (local dev)
  sync:config                               push config/tracks.yaml + companies.yaml to Supabase
  prep [list]                               application-package queue
  prep add <url>                            queue a posting (same as /prep <url> in Telegram)
  prep claim [--lease-min=180]              worker: take the next item, print {item, envelope} as JSON (or null)
  prep done <id>   < result.json            worker: package built; notifies Telegram
  prep fail <id>   < {"error": "..."}       worker: attempt failed; requeued until the attempt limit
  prep retry <id>                           requeue a failed item
  prep release <id> < {"note": "..."}       worker: could not run (usage limit); back to the queue, attempt not spent
  prep mark <application id> <applied|skipped|sent>
                                            Job_US tracker status -> the alert's match and its buttons
  buttons [--dry]                           redraw the buttons of every alert from the stored status
  rescore <company name> [--dry]            score the company's matches that never reached Telegram (a board's silent first
                                            read, a board that moved ATS) and send the ones that pass as alerts
  migrate:sqlite [state.json]               one-off: import the JSON file store into data/roleradar.db (stop poll + bot first)
  backup [--keep=7]                         consistent gzip copy of data/roleradar.db into data/backups/
`;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** Update the alert's buttons; the alert may be gone or unchanged, which is not worth failing for. */
async function prepButton(tg: Telegram | null, item: PrepItem, label: string): Promise<void> {
  if (!tg || !item.matchId || !item.telegramMessageId) return;
  // A card already marked applied or skipped keeps its status buttons; the package state shows on unmarked cards.
  const m = (await makeStore().listMatches({ limit: 100_000 })).find((x) => x.id === item.matchId);
  await tg.setKeyboard(item.telegramMessageId, keyboardFor(item.matchId, m?.status ?? "sent", label)).catch(() => {});
}

function readyText(item: PrepItem, r: PrepResult): string {
  const qs = r.questions.slice(0, 8).map((q) => `• ${esc(q.slice(0, 300))}`);
  if (r.questions.length > 8) qs.push(`… ${r.questions.length - 8} more in PACKAGE.md`);
  return [
    `📦 <b>Package ready</b>: ${esc(r.role ?? "?")} · ${esc(r.company ?? "?")}`,
    `Verdict: <b>${esc(r.verdict)}</b>. ${esc(r.summary)}`,
    ...(qs.length ? ["", `Questions for you (${r.questions.length}):`, ...qs] : ["", "No open questions."]),
    "",
    `Folder: <code>${esc(r.folder)}</code>`,
    `<a href="${esc(item.url)}">Posting</a> · nothing was submitted.`,
  ].join("\n");
}

function telegram(): Telegram | null {
  const t = process.env.TELEGRAM_BOT_TOKEN, c = process.env.TELEGRAM_CHAT_ID;
  return t && c ? new Telegram(t, c) : null;
}

async function main(): Promise<void> {
  switch (cmd) {
    case "adapter": {
      const [ats, slug] = args;
      const jobs = await getAdapter(ats).fetchJobs(slug);
      console.log(`${ats}/${slug}: ${jobs.length} open postings`);
      for (const j of jobs.slice(0, 15)) console.log(`  ${j.postedAt?.slice(0, 10) ?? "          "}  ${j.title}  [${j.location ?? "?"}${j.remote ? ", remote" : ""}]`);
      if (jobs.length > 15) console.log(`  … ${jobs.length - 15} more`);
      const withDesc = jobs.filter((j) => j.description).length;
      console.log(`descriptions: ${withDesc}/${jobs.length}, with dates: ${jobs.filter((j) => j.postedAt).length}`);
      break;
    }
    case "probe": {
      for (const q of args) {
        const hits = await probe(q);
        console.log(hits.length ? `${q}: ${hits.map((h) => `${h.ats}/${h.slug} (${h.jobs})`).join(", ")}` : `${q}: not found`);
      }
      break;
    }
    case "filter": {
      const [ats, slug] = args;
      const tracks = loadTracksFile();
      const jobs = await getAdapter(ats).fetchJobs(slug);
      let hit = 0;
      for (const j of jobs) {
        if (titleCandidate(j, tracks)) await enrichJob({ ats: ats as never, slug }, j);
        const t = matchTracks(j, tracks);
        if (t.length) { hit++; console.log(`  [${t.map((x) => x.key).join(",")}] ${j.title}  (${j.location ?? "?"})`); }
      }
      console.log(`${hit}/${jobs.length} jobs match a track`);
      break;
    }
    case "poll": {
      const store = makeStore();
      const dry = args.includes("--dry");
      const res = await runCycle(store, { notify: dry ? null : telegram(), score: !args.includes("--no-score"), log: console.log });
      console.log(`\n${res.ok}/${res.companies} boards ok, ${res.jobsSeen} open, ${res.jobsNew} new, ${res.matched.length} matched, ${res.matched.filter((m) => m.sent).length} sent`);
      for (const m of res.matched) console.log(`  [${m.track}${m.score != null ? ` ${m.score}/10` : ""}${m.sent ? " ✉" : ""}] ${m.company.name}: ${m.job.title} (${m.job.location ?? "?"})`);
      if (res.failed.length) console.log(`failed: ${res.failed.map((f) => `${f.company} (${f.error})`).join("; ")}`);
      if (res.resent || res.unsent) console.log(`outbox: ${res.resent} resent, ${res.unsent} still unsent`);
      if (res.jobErrors.length) console.log(`posting errors: ${res.jobErrors.join("; ")}`);
      break;
    }
    case "matches": {
      const store = makeStore();
      const status = (args[0] ?? "new,sent").split(",") as never;
      for (const m of await store.listMatches({ status, limit: 50 })) console.log(formatMatch(m).replace(/<[^>]+>/g, ""), "\n");
      break;
    }
    case "digest": {
      const hours = Number(args.find((a) => /^\d+$/.test(a)) ?? 24);
      const text = await buildDigest(makeStore(), hours);
      console.log(text.replace(/<[^>]+>/g, ""));
      const tg = telegram();
      if (!args.includes("--dry") && tg) await tg.sendText(text);
      break;
    }
    case "backlog": {
      const store = makeStore();
      if (!isLocalStore(store)) throw new Error("backlog needs STORE=sqlite or STORE=file");
      const num = (name: string, d: number) => Number(args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? d);
      const dry = args.includes("--dry");
      const maxAge = args.find((a) => a.startsWith("--max-age-days="));
      const res = await runBacklog(store, { notify: dry ? null : telegram(), alertMin: num("alert-min", 8), maxAlerts: num("alerts", 15), maxAgeDays: maxAge ? num("max-age-days", 0) : undefined, log: console.log });
      console.log(`\n${res.boards} boards, ${res.scored} scored, ${res.passing.length} pass the threshold, ${res.alerted} sent as alerts`);
      for (const m of res.passing.slice(0, 60)) console.log(`  ${m.score} ${m.company.name}: ${m.job.title} (${m.job.location ?? "?"})`);
      if (res.failed.length) console.log(`failed: ${res.failed.join("; ")}`);
      break;
    }
    case "discover": {
      const r = await discover({ dry: args.includes("--dry"), log: console.log });
      console.log(`+${r.added} boards, ${r.total} in the list${args.includes("--dry") ? " (dry, not saved)" : ""}`);
      break;
    }
    case "sweep": {
      const r = await runSweep(loadTracksFile(), { dry: args.includes("--dry"), all: args.includes("--all"), score: !args.includes("--no-score"), log: console.log });
      console.log(`${r.boards} boards read, ${r.failed} failed (${r.dead} dead), ${r.newJobs} new postings, ${r.hits} match ${JSON.stringify(r.byTrack)}`);
      console.log(`${r.scored} scored, ${r.passed} pass → inbox, ${r.pending} wait for tomorrow's budget, ${r.newWarm} boards with a first match`);
      for (const x of r.sample) console.log(`  [${x.track}${x.score != null ? ` ${x.score}` : ""}] ${x.company}: ${x.title}`);
      break;
    }
    case "boards": {
      const f = loadBoards();
      const all = Object.values(f.boards);
      const warm = all.filter((b) => b.lastHitAt && Date.now() - Date.parse(b.lastHitAt) < 30 * 86_400_000);
      const by = (k: string) => all.filter((b) => b.ats === k).length;
      console.log(`refreshed ${f.refreshedAt ?? "never"} · ${all.length} boards (greenhouse ${by("greenhouse")}, ashby ${by("ashby")}, lever ${by("lever")}, smartrecruiters ${by("smartrecruiters")})`);
      console.log(`checked ${all.filter((b) => b.lastCheckedAt).length} · warm ${warm.length} · dead ${all.filter((b) => b.dead).length} · inbox ${inboxSize()}`);
      break;
    }
    case "bot": {
      const tg = telegram();
      if (!tg) throw new Error("TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set");
      await runBot(makeStore(), tg);
      break;
    }
    case "sync:config": {
      const store = makeStore();
      if (!(store instanceof SupabaseStore)) throw new Error("STORE must be supabase");
      await store.replaceTracks(loadTracksFile());
      for (const c of loadCompaniesFile()) await store.upsertCompany(c);
      console.log("tracks and companies synced");
      break;
    }
    case "buttons": {
      const dry = args.includes("--dry");
      const tg = dry ? null : telegram();
      const cards = (await makeStore().listMatches({ limit: 100_000 })).filter((m) => m.telegramMessageId);
      let n = 0;
      for (const m of cards) {
        const rows = keyboardFor(m.id, m.status, prepLabel(m.id));
        if (dry) { console.log(`${m.telegramMessageId} ${m.status.padEnd(8)} ${rows.flat().map((b) => b.text).join(" | ")}`); continue; }
        // "message is not modified" and deleted messages are expected; Telegram allows ~30 edits a second.
        await tg?.setKeyboard(m.telegramMessageId!, rows).then(() => n++).catch(() => {});
        await new Promise((r) => setTimeout(r, 60));
      }
      console.log(dry ? `${cards.length} cards` : `redrawn ${n} of ${cards.length} cards`);
      break;
    }
    case "prep": {
      const [sub = "list", id] = args;
      const tg = telegram();
      if (sub === "list") {
        for (const x of listPrep()) console.log(`${x.id}  ${x.status.padEnd(7)}  try ${x.attempts}  ${x.requestedAt.slice(0, 16)}  ${x.result?.applicationId ?? x.url}${x.error ? `  (${x.error})` : ""}`);
      } else if (sub === "add") {
        if (!/^https?:\/\/\S+$/.test(id ?? "")) throw new Error("usage: prep add <posting url>");
        const m = (await makeStore().listMatches({ limit: 100_000 })).find((x) => x.job.url === id);
        const { item, existing } = enqueuePrep({ matchId: m?.id ?? null, url: id, telegramMessageId: m?.telegramMessageId ?? null });
        // Queued from the CLI (Claude's batches): show it on the alert at once, as the bot's own button does.
        if (!existing) await prepButton(tg, item, "📦 Queued");
        console.log(existing ? `already ${item.status}: ${item.id}` : `queued ${item.id}`);
      } else if (sub === "claim") {
        const lease = Number(args.find((a) => a.startsWith("--lease-min="))?.split("=")[1] ?? 180);
        const item = claimPrep(lease * 60_000);
        if (!item) { console.log("null"); break; }
        try {
          const envelope = await envelopeFor(makeStore(), item);
          console.log(JSON.stringify({ item, envelope }));
        } catch (e) {
          failPrep(item.id, `envelope: ${e instanceof Error ? e.message : e}`);
          throw e;
        }
        await prepButton(tg, item, "📦 Preparing…");
      } else if (sub === "done") {
        const r = JSON.parse(await readStdin()) as PrepResult;
        if (!r.applicationId || !["pursue", "hold", "skip"].includes(r.verdict) || !Array.isArray(r.questions)) throw new Error("bad result JSON");
        const item = finishPrep(id, r);
        await prepButton(tg, item, `📦 Ready: ${r.verdict}`);
        if (tg) setPrepReadyMessage(item.id, await tg.sendText(readyText(item, r), item.telegramMessageId));
        console.log(`ready ${item.id}`);
      } else if (sub === "fail") {
        const { error } = JSON.parse((await readStdin()) || "{}") as { error?: string };
        const item = failPrep(id, error ?? "unknown error");
        if (item.status === "failed") {
          await prepButton(tg, item, "📦 Failed, tap to retry");
          if (tg) await tg.sendText(`📦 <b>Package failed</b> after ${item.attempts} attempts: ${esc(item.error ?? "?")}\n<a href="${esc(item.url)}">Posting</a> · /prep retry ${item.id}`, item.telegramMessageId);
        } else await prepButton(tg, item, `📦 Queued (retry ${item.attempts + 1})`);
        console.log(`${item.status} ${item.id}`);
      } else if (sub === "release") {
        const { note } = JSON.parse((await readStdin()) || "{}") as { note?: string };
        const item = releasePrep(id);
        await prepButton(tg, item, `⏸ ${note ?? "Paused"}`);
        if (tg && note) await tg.sendText(`⏸ <b>Packages paused</b>: ${esc(note)}. The queue resumes on its own.`, item.telegramMessageId);
        console.log(`queued ${item.id}`);
      } else if (sub === "mark") {
        const status = args[2];
        if (!id || !["applied", "skipped", "sent"].includes(status ?? "")) throw new Error("usage: prep mark <application id> <applied|skipped|sent>");
        const item = listPrep().filter((x) => x.result?.applicationId === id || x.id === id).at(-1);
        if (!item?.matchId) { console.log(`no alert for ${id}`); break; }
        const store = makeStore();
        await store.updateMatch(item.matchId, { status: status as "applied" | "skipped" | "sent" });
        const msg = item.telegramMessageId ?? (await store.listMatches({ limit: 100_000 })).find((x) => x.id === item.matchId)?.telegramMessageId;
        if (tg && msg) await tg.setKeyboard(msg, keyboardFor(item.matchId, status, prepLabel(item.matchId))).catch(() => {});
        console.log(`${status} ${id}`);
      } else if (sub === "retry") {
        const item = retryPrep(id);
        console.log(item ? `queued ${item.id}` : `no failed item ${id}`);
      } else console.log(help);
      break;
    }
    case "rescore": {
      const name = args.filter((a) => !a.startsWith("--")).join(" ").trim().toLowerCase();
      if (!name) throw new Error("usage: rescore <company name> [--dry]");
      if (!scoringEnabled()) throw new Error("no scoring provider configured");
      const dry = args.includes("--dry");
      const tg = dry ? null : telegram();
      const store = makeStore();
      const tracks = loadTracksFile();
      const ms = (await store.listMatches({ limit: 100_000 })).filter(
        (m) => m.company.name.toLowerCase() === name && !m.telegramMessageId && (m.status === "watched" || m.status === "new") && !m.job.closedAt,
      );
      let sent = 0;
      for (const m of ms) {
        const track = tracks.find((t) => t.key === m.trackKey);
        if (!track || track.mode === "off") continue;
        const s = await scoreMatch(m.job, m.company, track);
        if (!s) { console.log(`  ? ${m.job.title}: scoring failed`); continue; }
        const reasons = { fit: s.fit, gaps: s.gaps };
        if (!dry) await store.updateMatch(m.id, { score: s.score, reasons });
        const pass = track.mode === "active" && s.score >= track.scoreThreshold;
        console.log(`  ${s.score}/10 ${pass ? "PASS" : "    "} [${track.key}] ${m.job.title} (${m.job.location ?? "?"})`);
        if (pass && tg) {
          const messageId = await tg.sendMatch({ ...m, score: s.score, reasons });
          await store.updateMatch(m.id, { status: "sent", sentAt: new Date().toISOString(), telegramMessageId: messageId });
          sent++;
        }
      }
      console.log(`${ms.length} unsent matches of "${name}", ${sent} sent${dry ? " (dry: nothing stored or sent)" : ""}`);
      break;
    }
    case "migrate:sqlite": {
      const from = resolve(args[0] ?? resolve(ROOT, "data/state.json"));
      const to = resolve(ROOT, "data/roleradar.db");
      if (existsSync(to)) throw new Error(`${to} exists: move it away to import again`);
      const state = JSON.parse(readFileSync(from, "utf8"));
      const tmp = `${to}.import`;
      for (const f of [tmp, `${tmp}-wal`, `${tmp}-shm`]) rmSync(f, { force: true });
      const db = new SqliteStore(tmp, { syncCompanies: false });
      const r = db.importState(state);
      const counts = db.counts();
      const sample = (await db.listMatches({ limit: 3 })).map((m) => `${m.score} ${m.company.name}: ${m.job.title}`);
      db.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      db.close();
      renameSync(tmp, to);
      console.log(`imported ${JSON.stringify(r)}`);
      console.log(`in the database ${JSON.stringify(counts)}; source had ${state.companies.length} companies, ${state.jobs.length} jobs, ${state.matches.length} matches`);
      console.log(`top matches: ${sample.join(" | ")}`);
      console.log(`size ${(statSync(to).size / 1e6).toFixed(1)} MB (state.json ${(statSync(from).size / 1e6).toFixed(1)} MB)`);
      break;
    }
    case "backup": {
      const keep = Number(args.find((a) => a.startsWith("--keep="))?.split("=")[1] ?? 7);
      const store = makeStore();
      if (!(store instanceof SqliteStore)) throw new Error("backup needs STORE=sqlite");
      const dir = resolve(ROOT, "data/backups");
      mkdirSync(dir, { recursive: true });
      const day = new Date().toISOString().slice(0, 10);
      const raw = resolve(dir, `roleradar-${day}.db`);
      rmSync(raw, { force: true });
      store.backupTo(raw);
      writeFileSync(`${raw}.gz`, gzipSync(readFileSync(raw)));
      rmSync(raw);
      const old = readdirSync(dir).filter((f) => /^roleradar-\d{4}-\d{2}-\d{2}\.db\.gz$/.test(f)).sort();
      for (const f of old.slice(0, Math.max(0, old.length - keep))) rmSync(resolve(dir, f));
      console.log(`backup ${raw}.gz ${(statSync(`${raw}.gz`).size / 1e6).toFixed(1)} MB, kept ${Math.min(old.length, keep)}`);
      break;
    }
    default:
      console.log(help);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
