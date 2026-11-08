import { makeStore, type Store } from "./store/index.js";
import { buildDigest } from "./core/digest.js";
import type { Telegram, TgUpdate } from "./notify/telegram.js";

/** Handle one Telegram update (button press or command). Shared by long polling and the webhook. */
export async function handleUpdate(store: Store, tg: Telegram, u: TgUpdate): Promise<void> {
  const cb = u.callback_query;
  if (cb?.data?.startsWith("m:")) {
    const [, matchId, action] = cb.data.split(":");
    if (action === "applied" || action === "skipped") {
      await store.updateMatch(matchId, { status: action });
      await tg.answerCallback(cb.id, action === "applied" ? "Marked as applied" : "Skipped");
      if (cb.message) await tg.editMarkup(cb.message.message_id, action === "applied" ? "✅ Applied" : "⏭ Skipped");
    }
    return;
  }
  if (cb) { await tg.answerCallback(cb.id, ""); return; }
  const text = u.message?.text?.trim();
  if (!text) return;
  if (text === "/start" || text === "/help") {
    await tg.sendText("RoleRadar bot.\n/recent [hours] [limit] – what came in (default 24h, 15 rows)\n/night – last 12h\n/stats – totals\nButtons under each alert: Applied / Skip.");
  } else if (text.startsWith("/recent") || text === "/night") {
    const [, h, l] = text.split(/\s+/);
    await tg.sendText(await buildDigest(store, text === "/night" ? 12 : Number(h) || 24, Number(l) || 15));
  } else if (text === "/stats") {
    const all = await store.listMatches({ limit: 1000 });
    const by = (s: string) => all.filter((m) => m.status === s).length;
    await tg.sendText(`matches: ${all.length} · new ${by("new")} · sent ${by("sent")} · applied ${by("applied")} · skipped ${by("skipped")} · watched ${by("watched")}`);
  }
}

/** Long polling loop for local development. In production the same handler sits behind a webhook. */
export async function runBot(store: Store, tg: Telegram): Promise<void> {
  let offset = 0;
  console.log("bot: long polling (ctrl-c to stop)");
  for (;;) {
    try {
      const updates = await tg.getUpdates(offset);
      for (const u of updates) {
        offset = u.update_id + 1;
        // The file store is a snapshot loaded at construction; the poll timer rewrites the file every
        // 15 minutes, so re-open it per update instead of answering from (and saving) a stale copy.
        const fresh = process.env.STORE === "supabase" ? store : makeStore();
        await handleUpdate(fresh, tg, u).catch((e) => console.error("update failed:", e));
      }
    } catch (e) {
      console.error("getUpdates failed:", e);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}
