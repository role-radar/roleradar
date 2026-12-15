import { makeStore, type Store } from "./store/index.js";
import { buildDigest } from "./core/digest.js";
import { doneKeyboard, matchKeyboard, type Telegram, type TgUpdate } from "./notify/telegram.js";
import { addPrepNote, enqueuePrep, listPrep, retryPrep, type NoteAction, type PrepItem } from "./prep/queue.js";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const HELP = [
  "RoleRadar bot.",
  "/recent [hours] [limit] – what came in (default 24h, 15 rows)",
  "/night – last 12h",
  "/stats – totals",
  "/prep &lt;posting url&gt; – queue an application package for any posting",
  "/prep – package queue; /prep retry &lt;id&gt; – requeue a failed one",
  "Reply to an alert or its package message with text – a note for the package (rebuilds a finished one)",
  "Buttons under each alert: 📦 Prepare package / ⬜ Apply / ⏭ Skip. ✅ Applied means it is recorded (by the button or by the Job_US tracker); ↩️ Undo brings the buttons back.",
  "Packages are built on the laptop: it picks the queue up when it is awake, so a request made while it sleeps waits.",
].join("\n");

function prepLine(x: PrepItem): string {
  const what = x.result ? `${x.result.company ?? "?"}: ${x.result.role ?? "?"}` : x.url;
  const state = x.status === "ready" ? `ready, ${x.result?.verdict}` : x.status === "failed" ? `failed: ${x.error ?? "?"}` : x.status;
  return `<code>${x.id}</code> ${esc(state)} · <a href="${esc(x.url)}">${esc(what)}</a>`;
}

/** Label of the package button for a match, as the worker last set it (see prepButton in cli.ts). */
export function prepLabel(matchId: string): string | undefined {
  const x = listPrep().filter((p) => p.matchId === matchId).at(-1);
  if (!x) return undefined;
  if (x.status === "queued") return "📦 Queued";
  if (x.status === "running") return "📦 Preparing…";
  if (x.status === "ready") return `📦 Ready: ${x.result?.verdict ?? "?"}`;
  return "📦 Failed, tap to retry";
}

/** Handle one Telegram update (button press or command). Shared by long polling and the webhook. */
export async function handleUpdate(store: Store, tg: Telegram, u: TgUpdate): Promise<void> {
  const cb = u.callback_query;
  if (cb?.data?.startsWith("m:")) {
    const [, matchId, action] = cb.data.split(":");
    if (action === "applied" || action === "skipped") {
      await store.updateMatch(matchId, { status: action });
      await tg.answerCallback(cb.id, action === "applied" ? "Marked as applied" : "Skipped");
      if (cb.message) await tg.setKeyboard(cb.message.message_id, doneKeyboard(matchId, action));
    } else if (action === "undo") {
      // The card was sent before it was marked, so "sent" is the status it had.
      await store.updateMatch(matchId, { status: "sent" });
      await tg.answerCallback(cb.id, "Undone");
      if (cb.message) await tg.setKeyboard(cb.message.message_id, matchKeyboard(matchId, prepLabel(matchId)));
    } else if (action === "prep") {
      const m = (await store.listMatches({ limit: 100_000 })).find((x) => x.id === matchId);
      if (!m) { await tg.answerCallback(cb.id, "This posting is no longer in the store"); return; }
      // One package per posting: pressing again shows the existing one instead of rebuilding it.
      const done = listPrep().filter((x) => x.matchId === matchId && x.status === "ready").at(-1);
      if (done) { await tg.answerCallback(cb.id, `Package already prepared: ${done.result?.folder ?? done.id}`); return; }
      const { item, existing } = enqueuePrep({ matchId, url: m.job.url, telegramMessageId: cb.message?.message_id ?? null });
      await tg.answerCallback(cb.id, existing ? `Already ${item.status}` : "Queued: the laptop picks it up when it is awake");
      if (cb.message) await tg.setKeyboard(cb.message.message_id, matchKeyboard(matchId, "📦 Queued"));
    }
    return;
  }
  if (cb) { await tg.answerCallback(cb.id, ""); return; }
  const text = u.message?.text?.trim();
  if (!text) return;
  const replyTo = u.message?.reply_to_message?.message_id;
  if (replyTo && !text.startsWith("/")) {
    await handleNote(store, tg, u.message!, replyTo, text);
    return;
  }
  if (text === "/start" || text === "/help") {
    await tg.sendText(HELP);
  } else if (text.startsWith("/recent") || text === "/night") {
    const [, h, l] = text.split(/\s+/);
    await tg.sendText(await buildDigest(store, text === "/night" ? 12 : Number(h) || 24, Number(l) || 15));
  } else if (text === "/stats") {
    const all = await store.listMatches({ limit: 1000 });
    const by = (s: string) => all.filter((m) => m.status === s).length;
    await tg.sendText(`matches: ${all.length} · new ${by("new")} · sent ${by("sent")} · applied ${by("applied")} · skipped ${by("skipped")} · watched ${by("watched")}`);
  } else if (text === "/prep" || text === "/queue") {
    const items = listPrep();
    const open = items.filter((x) => x.status === "queued" || x.status === "running");
    const recent = items.filter((x) => x.status === "ready" || x.status === "failed").slice(-5);
    await tg.sendText([`<b>Packages</b> · waiting ${open.length}`, ...open.map(prepLine), ...(recent.length ? ["", "Last finished:", ...recent.map(prepLine)] : [])].join("\n"));
  } else if (text.startsWith("/prep retry")) {
    const id = text.split(/\s+/)[2] ?? "";
    const item = retryPrep(id);
    await tg.sendText(item ? `Requeued <code>${esc(id)}</code>` : `No failed request <code>${esc(id)}</code>`, u.message?.message_id);
  } else if (text.startsWith("/prep ")) {
    const url = text.split(/\s+/)[1] ?? "";
    if (!/^https?:\/\/\S+$/.test(url)) { await tg.sendText("Usage: /prep &lt;posting url&gt;", u.message?.message_id); return; }
    const m = (await store.listMatches({ limit: 100_000 })).find((x) => x.job.url === url);
    // Thread the result under the original alert when there is one; it also gets its buttons updated.
    const { item, existing } = enqueuePrep({ matchId: m?.id ?? null, url, telegramMessageId: m?.telegramMessageId ?? u.message?.message_id ?? null });
    await tg.sendText(existing ? `Already ${item.status}: <code>${item.id}</code>` : `Queued <code>${item.id}</code>: the laptop picks it up when it is awake`, u.message?.message_id);
  }
}

/**
 * A reply to an alert card or to its "package ready" message is a note for that posting's package: it joins
 * a waiting request, queues a rebuild after a running one, or queues a rebuild of a finished one. The note
 * goes into the worker's prompt, so only the configured chat may add one (anyone can message a bot, and
 * message ids in another chat could collide with an alert's).
 */
async function handleNote(store: Store, tg: Telegram, msg: NonNullable<TgUpdate["message"]>, replyTo: number, note: string): Promise<void> {
  if (String(msg.chat.id) !== process.env.TELEGRAM_CHAT_ID) return;
  const prep = listPrep().filter((x) => x.telegramMessageId === replyTo || x.readyMessageId === replyTo).at(-1);
  const m = (await store.listMatches({ limit: 100_000 })).find((x) => x.telegramMessageId === replyTo || (prep?.matchId != null && x.id === prep.matchId));
  const url = m?.job.url ?? prep?.url;
  if (!url) {
    await tg.sendText("Reply to a job alert or to its package message to leave a note for the package.", msg.message_id);
    return;
  }
  const { item, action } = addPrepNote({ matchId: m?.id ?? prep?.matchId ?? null, url, telegramMessageId: m?.telegramMessageId ?? prep?.telegramMessageId ?? replyTo }, note.slice(0, 2000));
  const said: Record<NoteAction, string> = {
    added: "📝 Note added: the package is still waiting in the queue.",
    after: "📝 Note saved: the package is being built now, it will be rebuilt with your note right after.",
    rebuild: "📝 Note saved: the package will be rebuilt with it.",
    queued: "📝 Queued a package with your note.",
  };
  await tg.sendText(`${said[action]} <code>${item.id}</code>`, msg.message_id);
  const card = item.telegramMessageId;
  if (card && item.matchId && action !== "added" && action !== "after") await tg.setKeyboard(card, matchKeyboard(item.matchId, "📦 Queued")).catch(() => {});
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
