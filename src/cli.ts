#!/usr/bin/env tsx
import { loadEnv, loadTracksFile, loadCompaniesFile } from "./config.js";
import { getAdapter } from "./ats/index.js";
import { matchTracks } from "./filter.js";
import { makeStore, SupabaseStore } from "./store/index.js";
import { runCycle } from "./core/poll.js";
import { probe } from "./probe.js";
import { Telegram, formatMatch } from "./notify/telegram.js";
import { runBot } from "./bot.js";
import { buildDigest } from "./core/digest.js";

loadEnv();
const [cmd, ...args] = process.argv.slice(2);

const help = `roleradar
  adapter <greenhouse|lever|ashby> <slug>   fetch a board and print a summary
  probe <company name | ATS url> [...]      find the ATS board(s) for a company
  filter <greenhouse|lever|ashby> <slug>    fetch a board and show which tracks each job hits
  poll [--dry] [--no-score]                 one polling cycle (dry = no Telegram)
  matches [status,...]                      list stored matches (default: new,sent)
  digest [hours] [--dry]                    what accumulated in the last N hours (default 24); sends to Telegram unless --dry
  bot                                       long-poll Telegram for button presses (local dev)
  sync:config                               push config/tracks.yaml + companies.yaml to Supabase
`;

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
    default:
      console.log(help);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
