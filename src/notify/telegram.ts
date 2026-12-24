import type { MatchRow } from "../store/types.js";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * `history`: other postings of the same company already marked applied (Danil 2026-12-24 queued a package at
 * CoreWeave without remembering an earlier process there).
 */
export function formatMatch(m: MatchRow, history: string[] = []): string {
  const j = m.job;
  const lines = [
    `<b>${esc(j.title)}</b> · ${esc(m.company.name)}`,
    [j.location, j.remote ? "remote" : null, j.compensation].filter(Boolean).map((x) => esc(String(x))).join(" · "),
  ];
  if (history.length) lines.push(`📌 Already applied here: ${esc(history.slice(0, 3).join("; "))}`);
  if (m.company.source === "discovery") lines.push("🛰 New company from the wide search");
  if (m.trackKey === "skills") lines.push("🧩 Matched by skills: the title is outside the tracks");
  if (m.score != null) lines.push(`Score <b>${m.score}/10</b> · track ${esc(m.trackKey)}`);
  else lines.push(`Track ${esc(m.trackKey)}`);
  if (m.reasons?.fit?.length) lines.push(`+ ${esc(m.reasons.fit.slice(0, 2).join("; "))}`);
  if (m.reasons?.gaps?.length) lines.push(`− ${esc(m.reasons.gaps.slice(0, 2).join("; "))}`);
  if (j.postedAt) lines.push(`Posted ${j.postedAt.slice(0, 10)}`);
  lines.push(`<a href="${esc(j.url)}">Open posting</a>`);
  return lines.filter(Boolean).join("\n");
}

/**
 * Buttons under an alert. `prep` is the label of the package row: "📦 Prepare" until a package is requested,
 * then its state ("📦 Queued", "📦 Ready", ...); pressing it again re-queues only a failed request.
 * The apply button is an action, so it carries an empty box: "✅ Applied" only ever shows a recorded status
 * (Danil 2026-12-03: a green check on an unmarked card read as "already applied").
 */
export function matchKeyboard(matchId: string, prep = "📦 Prepare package"): { text: string; callback_data: string }[][] {
  return [
    [{ text: prep, callback_data: `m:${matchId}:prep` }],
    [
      { text: "⬜ Apply", callback_data: `m:${matchId}:applied` },
      { text: "⏭ Skip", callback_data: `m:${matchId}:skipped` },
    ],
  ];
}

/** Buttons after Applied or Skip: the status as a label, plus Undo, which brings back matchKeyboard. */
export function doneKeyboard(matchId: string, status: "applied" | "skipped"): { text: string; callback_data: string }[][] {
  return [
    [
      { text: status === "applied" ? "✅ Applied" : "⏭ Skipped", callback_data: "noop" },
      { text: "↩️ Undo", callback_data: `m:${matchId}:undo` },
    ],
  ];
}

/** The buttons a card should show for the match's current status. */
export function keyboardFor(matchId: string, status: string, prep?: string): { text: string; callback_data: string }[][] {
  return status === "applied" || status === "skipped" ? doneKeyboard(matchId, status) : matchKeyboard(matchId, prep);
}

export class Telegram {
  constructor(
    private token: string,
    private chatId: string,
  ) {}

  /**
   * One Bot API call with a time limit and retries. The VPS loses the route to api.telegram.org every few minutes
   * (ETIMEDOUT in the bot log, 2026-12-24), and one failed sendMessage used to abort the whole poll cycle and lose
   * the alert. Network errors, 429 and 5xx are retried; other API errors ("message is not modified", a deleted
   * message) are final. A retried send can rarely arrive twice, which beats not arriving.
   */
  private async call<T>(method: string, body: unknown, opts: { timeoutMs?: number; attempts?: number } = {}): Promise<T> {
    const attempts = opts.attempts ?? 4;
    let last: unknown;
    for (let i = 0; i < attempts; i++) {
      if (i) await new Promise((r) => setTimeout(r, Math.min(2000 * 2 ** (i - 1), 15_000)));
      let res: Response;
      try {
        res = await fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
        });
      } catch (e) {
        last = e; // network error or timeout
        continue;
      }
      const data = (await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }))) as {
        ok: boolean; result: T; description?: string; parameters?: { retry_after?: number };
      };
      if (data.ok) return data.result;
      last = new Error(`telegram ${method}: ${data.description}`);
      if (res.status === 429) await new Promise((r) => setTimeout(r, Math.min((data.parameters?.retry_after ?? 3) * 1000, 30_000)));
      else if (res.status < 500) throw last;
    }
    throw last instanceof Error ? last : new Error(`telegram ${method}: ${String(last)}`);
  }

  async sendMatch(m: MatchRow, history: string[] = []): Promise<number> {
    const r = await this.call<{ message_id: number }>("sendMessage", {
      chat_id: this.chatId,
      text: formatMatch(m, history),
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: matchKeyboard(m.id) },
    });
    return r.message_id;
  }

  /** Plain message; `replyTo` threads it under an earlier message (sent anyway if that message is gone). */
  async sendText(text: string, replyTo?: number | null): Promise<number> {
    const r = await this.call<{ message_id: number }>("sendMessage", {
      chat_id: this.chatId,
      text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
    });
    return r.message_id;
  }

  async setKeyboard(messageId: number, rows: { text: string; callback_data: string }[][]): Promise<void> {
    await this.call("editMessageReplyMarkup", { chat_id: this.chatId, message_id: messageId, reply_markup: { inline_keyboard: rows } });
  }

  async answerCallback(id: string, text: string): Promise<void> {
    await this.call("answerCallbackQuery", { callback_query_id: id, text });
  }

  async editMarkup(messageId: number, label: string): Promise<void> {
    await this.call("editMessageReplyMarkup", {
      chat_id: this.chatId,
      message_id: messageId,
      reply_markup: { inline_keyboard: [[{ text: label, callback_data: "noop" }]] },
    });
  }

  async getUpdates(offset: number, timeoutSec = 30): Promise<TgUpdate[]> {
    // Long poll: the server holds the request up to timeoutSec; the bot loop does its own retrying.
    return this.call<TgUpdate[]>("getUpdates", { offset, timeout: timeoutSec, allowed_updates: ["callback_query", "message"] }, { timeoutMs: (timeoutSec + 15) * 1000, attempts: 1 });
  }
}

export interface TgUpdate {
  update_id: number;
  callback_query?: { id: string; data?: string; message?: { message_id: number } };
  message?: { message_id: number; text?: string; chat: { id: number }; reply_to_message?: { message_id: number } };
}
