// Thin Telegram Bot API client: only the methods this bot uses.

export interface TgUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  username?: string;
}

export interface TgChat {
  id: number;
  type: "private" | "group" | "supergroup" | "channel";
  title?: string;
}

export interface TgEntity {
  type: string;
  offset: number;
  length: number;
}

export interface TgMessage {
  message_id: number;
  date: number;
  chat: TgChat;
  from?: TgUser;
  text?: string;
  entities?: TgEntity[];
  caption?: string;
  document?: { file_id: string; file_name?: string; mime_type?: string; file_size?: number };
  reply_to_message?: TgMessage;
  /** Messages the bot cannot read; only their presence matters. */
  voice?: { file_id: string };
  audio?: { file_id: string };
  video_note?: { file_id: string };
  video?: { file_id: string };
  photo?: { file_id: string }[];
  /** Set on the service message Telegram posts when a group becomes a supergroup. */
  migrate_to_chat_id?: number;
}

export interface TgCallbackQuery {
  id: string;
  from: TgUser;
  message?: TgMessage;
  data?: string;
}

export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: TgCallbackQuery;
}

export interface InlineButton {
  text: string;
  callback_data: string;
}

export class TelegramError extends Error {
  constructor(
    readonly method: string,
    readonly status: number,
    readonly description: string,
    readonly retryAfter?: number,
    /** The chat's new id, when the send failed because the group became a supergroup. */
    readonly migrateTo?: number,
  ) {
    super(`Telegram ${method} failed (${status}): ${description}`);
  }
}

const MAX_TEXT = 4096;

/** Split on line breaks where possible so each part fits Telegram's limit. */
export function splitText(text: string, limit = MAX_TEXT): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n", limit);
    if (cut < limit / 2) cut = rest.lastIndexOf(" ", limit);
    if (cut < limit / 2) cut = limit;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\s+/, "");
  }
  if (rest.length) out.push(rest);
  return out;
}

export class Telegram {
  constructor(
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  /** The numeric bot id is the part of the token before the colon. */
  get botId(): number {
    return Number(this.token.split(":")[0]);
  }

  async call<T = unknown>(method: string, body: Record<string, unknown>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.fetchImpl(`https://api.telegram.org/bot${this.token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        result?: T;
        description?: string;
        parameters?: { retry_after?: number; migrate_to_chat_id?: number };
      };
      if (res.ok && data.ok) return data.result as T;
      const retryAfter = data.parameters?.retry_after;
      // One short wait on flood control; anything longer is left to the caller's retry.
      if (res.status === 429 && attempt === 0 && retryAfter !== undefined && retryAfter <= 5) {
        await new Promise((r) => setTimeout(r, retryAfter * 1000));
        continue;
      }
      throw new TelegramError(method, res.status, data.description ?? "unknown error", retryAfter, data.parameters?.migrate_to_chat_id);
    }
  }

  getMe(): Promise<TgUser> {
    return this.call<TgUser>("getMe", {});
  }

  /** Plain text on purpose: no parse_mode means nothing to escape and no send failures on odd characters. */
  async sendMessage(
    chatId: number,
    text: string,
    /** `keys`: ready-made questions shown under the text box (a tap sends one); `null` takes them away. */
    opts: { replyTo?: number; buttons?: InlineButton[]; keys?: string[] | null } = {},
  ): Promise<TgMessage> {
    const chunks = splitText(text);
    let last!: TgMessage;
    for (let i = 0; i < chunks.length; i++) {
      const isLast = i === chunks.length - 1;
      last = await this.call<TgMessage>("sendMessage", {
        chat_id: chatId,
        text: chunks[i],
        link_preview_options: { is_disabled: true },
        ...(i === 0 && opts.replyTo
          ? { reply_parameters: { message_id: opts.replyTo, allow_sending_without_reply: true } }
          : {}),
        ...(isLast && opts.buttons ? { reply_markup: { inline_keyboard: [opts.buttons] } } : {}),
        ...(isLast && !opts.buttons && opts.keys
          ? { reply_markup: { keyboard: opts.keys.map((text) => [{ text }]), resize_keyboard: true, is_persistent: true } }
          : {}),
        ...(isLast && !opts.buttons && opts.keys === null ? { reply_markup: { remove_keyboard: true } } : {}),
      });
    }
    return last;
  }

  editMessageText(chatId: number, messageId: number, text: string): Promise<unknown> {
    return this.call("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text: text.slice(0, MAX_TEXT),
      link_preview_options: { is_disabled: true },
    });
  }

  answerCallbackQuery(id: string, text?: string): Promise<unknown> {
    return this.call("answerCallbackQuery", { callback_query_id: id, ...(text ? { text } : {}) });
  }

  /** Fetches a file someone sent to the bot. Telegram serves bot downloads up to 20 MB. */
  async downloadFile(fileId: string): Promise<ArrayBuffer> {
    const file = await this.call<{ file_path?: string }>("getFile", { file_id: fileId });
    if (!file.file_path) throw new TelegramError("getFile", 0, "no file path");
    const res = await this.fetchImpl(`https://api.telegram.org/file/bot${this.token}/${file.file_path}`);
    if (!res.ok) throw new TelegramError("download", res.status, "download failed");
    return res.arrayBuffer();
  }

  sendTyping(chatId: number): Promise<unknown> {
    return this.call("sendChatAction", { chat_id: chatId, action: "typing" });
  }
}
