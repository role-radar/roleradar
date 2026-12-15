import type { MatchRow } from "../store/types.js";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function formatMatch(m: MatchRow): string {
  const j = m.job;
  const lines = [
    `<b>${esc(j.title)}</b> · ${esc(m.company.name)}`,
    [j.location, j.remote ? "remote" : null, j.compensation].filter(Boolean).map((x) => esc(String(x))).join(" · "),
  ];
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

  private async call<T>(method: string, body: unknown): Promise<T> {
    const res = await fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json()) as { ok: boolean; result: T; description?: string };
    if (!data.ok) throw new Error(`telegram ${method}: ${data.description}`);
    return data.result;
  }

  async sendMatch(m: MatchRow): Promise<number> {
    const r = await this.call<{ message_id: number }>("sendMessage", {
      chat_id: this.chatId,
      text: formatMatch(m),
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
    return this.call<TgUpdate[]>("getUpdates", { offset, timeout: timeoutSec, allowed_updates: ["callback_query", "message"] });
  }
}

export interface TgUpdate {
  update_id: number;
  callback_query?: { id: string; data?: string; message?: { message_id: number } };
  message?: { message_id: number; text?: string; chat: { id: number }; reply_to_message?: { message_id: number } };
}
