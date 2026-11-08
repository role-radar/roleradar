import { schedules, logger } from "@trigger.dev/sdk";
import { buildDigest } from "../core/digest.js";
import { makeStore } from "../store/index.js";
import { runCycle } from "../core/poll.js";
import { Telegram } from "../notify/telegram.js";

/** Every 15 minutes: poll all boards, alert on new matches. Env vars come from the trigger.dev project settings. */
export const pollBoards = schedules.task({
  id: "poll-boards",
  cron: "*/15 * * * *",
  maxDuration: 540,
  run: async () => {
    const store = makeStore();
    const tg = process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID ? new Telegram(process.env.TELEGRAM_BOT_TOKEN, process.env.TELEGRAM_CHAT_ID) : null;
    const res = await runCycle(store, { notify: tg, concurrency: 6, log: (m) => logger.info(m) });
    logger.info("cycle done", { ok: res.ok, companies: res.companies, jobsSeen: res.jobsSeen, jobsNew: res.jobsNew, matched: res.matched.length, sent: res.matched.filter((m) => m.sent).length, failed: res.failed });
    return res;
  },
});

/** Daily 08:00 Belgrade: health digest so silence never means "broken". */
export const dailyDigest = schedules.task({
  id: "daily-digest",
  cron: { pattern: "0 8 * * *", timezone: "Europe/Belgrade" },
  run: async () => {
    const store = makeStore();
    const tg = process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID ? new Telegram(process.env.TELEGRAM_BOT_TOKEN, process.env.TELEGRAM_CHAT_ID) : null;
    const text = await buildDigest(store, 24);
    if (tg) await tg.sendText(text);
    return { ok: true };
  },
});
