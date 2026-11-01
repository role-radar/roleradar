import { task } from "@trigger.dev/sdk";
import { makeStore } from "../store/index.js";
import { Telegram, type TgUpdate } from "../notify/telegram.js";
import { handleUpdate } from "../bot.js";

/**
 * Telegram update handler. Point the bot webhook at a tiny HTTP endpoint (Vercel/Supabase Edge) that
 * calls `tasks.trigger("telegram-update", update)`, or run `npm run bot` locally for long polling.
 */
export const telegramUpdate = task({
  id: "telegram-update",
  run: async (update: TgUpdate) => {
    const tg = new Telegram(process.env.TELEGRAM_BOT_TOKEN!, process.env.TELEGRAM_CHAT_ID!);
    await handleUpdate(makeStore(), tg, update);
  },
});
