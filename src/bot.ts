import type { Store } from "./store/index.js";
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
    await tg.sendText("job-monitor bot. Commands: /stats, /recent");
  } else if (text === "/stats") {
    const all = await store.listMatches({ limit: 1000 });
    const by = (s: string) => all.filter((m) => m.status === s).length;
    await tg.sendText(`matches: ${all.length} · new ${by("new")} · sent ${by("sent")} · applied ${by("applied")} · skipped ${by("skipped")} · watched ${by("watched")}`);
  } else if (text === "/recent") {
    const rows = await store.listMatches({ status: ["sent", "new"], limit: 5 });
    await tg.sendText(rows.length ? rows.map((m) => `• ${m.company.name}: ${m.job.title} (${m.score ?? "-"}/10)\n${m.job.url}`).join("\n\n") : "nothing yet");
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
        await handleUpdate(store, tg, u).catch((e) => console.error("update failed:", e));
      }
    } catch (e) {
      console.error("getUpdates failed:", e);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}
