// The bot itself: one Durable Object that owns the database, answers questions
// from the uploaded documents, talks to Telegram and to browsers, and wakes
// itself up when a reminder is due or work is waiting.

import { DurableObject } from "cloudflare:workers";
import { answer, buildSystem, type ToolHandlers } from "./assistant";
import { ChainExhausted, parseChain, withFallback, type Engine, type WorkersAiBinding } from "./engine";
import { isPlainText, isSupported, MAX_SHEET_CHARS, reviewSheet, rewriteAsSheet, type SourceFile } from "./ingest";
import { scheduleOf, Store, type DeliveryRow, type DocumentRow } from "./store";
import { Telegram, TelegramError, type TgCallbackQuery, type TgMessage, type TgUpdate, type TgUser } from "./telegram";
import {
  describeInstant, describeSchedule, isValidDate, isValidTime, localParts, nextOccurrence, type Schedule, type ScheduleKind,
} from "./time";
import { log, randomToken, secretsEqual, sha256Hex, toBase64 } from "./util";

export interface Env {
  BOT: DurableObjectNamespace<FamilyBot>;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  GEMINI_API_KEY?: string;
  /** Cloudflare's own models, in the bot's account. Present when the Worker is deployed with the "ai" binding. */
  AI?: Ai;
  /** Lets family members and carers in. Travels inside invite links. */
  JOIN_CODE: string;
  /** Makes its holder the owner: uploads documents, sees who is connected, gets alerts. */
  ADMIN_CODE: string;
  TIMEZONE: string;
  /** Engines for answering questions, in order of preference. See engine.ts. */
  MODEL_CHAIN: string;
  /** Engines for turning an uploaded file into a fact sheet: accuracy over speed. */
  INGEST_CHAIN: string;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Browser conversations get ids far above anything Telegram hands out. */
const WEB_CHAT_BASE = 9_000_000_000_000_000;

export const LIMITS = {
  /** Questions per chat per hour that reach a model. */
  questionsPerChatHour: 40,
  /** Questions per day across every chat. */
  questionsPerDay: 300,
  maxQuestionChars: 2000,
  historyMessages: 12,
  historyWindow: 12 * HOUR,
  historyRetention: 7 * DAY,
  joinAttemptsPerChatHour: 5,
  /** Attempts across all chats in a day after which the owner is warned. Nothing is locked: the code is too long to guess. */
  joinAttemptsAlert: 30,
  remindersPerChat: 20,
  reminderTextChars: 300,
  /** How long to wait for a confirmation before sending the reminder again. */
  nagInterval: 10 * MINUTE,
  maxNags: 3,
  /** A reminder found this long after its time (an outage) is reported as missed, not sent as if on time. */
  staleAfter: 6 * HOUR,
  lateNoteAfter: 10 * MINUTE,
  /** Free models are slow: one engine may take this long before the next is tried… */
  answerAttempt: 60_000,
  /** …and this is how long a person waits at most before being told to try again. */
  answerDeadline: 150_000,
  /** Questions one chat may have waiting; more are turned away until the bot catches up. */
  pendingPerChat: 3,
  /** An answer Telegram refused is sent once more after this long… */
  answerResend: 2000,
  /** …or after the wait Telegram asked for; a longer wait than this is not waited out, as questions are answered one at a time. */
  answerResendMax: 15_000,
  uploadBytes: 10 * 1024 * 1024,
  documents: 20,
  /** All switched-on documents together: they are read in full on every question. */
  activeChars: 300_000,
  webSessions: 50,
  ingestAttempt: 240_000,
  ingestDeadline: 9 * MINUTE,
  ingestAttempts: 8,
};

/**
 * The commands Telegram lists after "/". Bump the version whenever a list changes.
 * scripts/telegram-setup.mjs sets the same everyday three: keep the two alike.
 */
const MENU_VERSION = "1";
const MENU = {
  everyone: [
    { command: "help", description: "מה אפשר לשאול ולבקש" },
    { command: "reminders", description: "התזכורות הפעילות" },
    { command: "forget", description: "למחוק את היסטוריית השיחה" },
  ],
  group: [
    { command: "always", description: "לענות לכל הודעה בקבוצה" },
    { command: "mention", description: "לענות רק לתיוג" },
    { command: "join", description: "לחבר את הקבוצה הזו" },
  ],
  owner: [
    { command: "docs", description: "המסמכים" },
    { command: "chats", description: "מי מחובר" },
  ],
};

/**
 * Questions that fit most family documents, offered as keys under the text box in Telegram.
 * The page offers the same three (SUGGESTIONS in public/app.js): change both together.
 */
export const QUICK_QUESTIONS = ["מה התוכנית להיום?", "מתי אוספים היום?", "מה צריך לזכור הערב?"];

export const TEXT = {
  private: "זה בוט פרטי של המשפחה. מצטרפים דרך קישור ההצטרפות שקיבלתם.",
  joined: "מחובר ✓ אפשר לשאול אותי על מה שכתוב במסמכים של המשפחה ולבקש תזכורות. ‎/help להסבר קצר.",
  // A group is told what Telegram needs before a question can reach the bot at all (D33).
  joinedGroup: "מחובר ✓ כדי שאראה את השאלות כאן, מי שמנהל את הקבוצה צריך להפוך אותי למנהל בה, וכדאי לכבות לי שם את כל ההרשאות. אחרי זה מתייגים אותי או משיבים להודעה שלי. ‎/help להסבר קצר.",
  alreadyJoined: "הצ'אט הזה כבר מחובר.",
  owner: "אתם בעלי הבוט: אשלח לכאן התראות על תקלות ועל כל מי שמצטרף.\nשולחים לי כאן קובץ PDF או טקסט כדי להוסיף מסמך.\n‎/docs — המסמכים\n‎/chats — מי מחובר\n‎/revoke — לנתק ולחסום צ'אט\nכדי לחבר קבוצה, מצרפים אותי אליה ושולחים בה ‎/join\nבקבוצה אפשר לשלוח ‎/always כדי שאענה לכל הודעה בלי תיוג, ו‑‎/mention כדי לחזור לתיוג בלבד",
  help: [
    "אפשר לשאול אותי כל דבר שכתוב במסמכים של המשפחה, למשל: מתי אוספים היום? מה החוג מחר ומה להביא? איך עושים את שגרת הערב?",
    "אפשר גם לבקש תזכורת: תזכיר לנו מחר ב‑17:30 לצאת. או: תזכיר כל יום ב‑8:00 לתת תרופה, עם אישור.",
    "תזכורת שנשמרה מופיעה בתשובה שלי עם המספר שלה. אם אין מספר, היא לא נשמרה.",
    "",
    "‎/reminders — התזכורות הפעילות",
    "‎/forget — למחוק את היסטוריית השיחה שלי בצ'אט הזה",
    "בקבוצה מתייגים אותי או משיבים להודעה שלי. כדי שאראה תיוגים, מי שמנהל את הקבוצה צריך להפוך אותי למנהל בה, וכדאי לכבות לי שם את כל ההרשאות.",
    "אני עונה תוך כמה שניות עד דקה.",
  ].join("\n"),
  noReminders: "אין תזכורות פעילות.",
  forgot: "מחקתי את היסטוריית השיחה בצ'אט הזה. התזכורות נשארו.",
  textOnly: "אני קורא רק הודעות כתובות, לא הקלטות ולא תמונות. אפשר לכתוב לי את השאלה.",
  tooLong: "ההודעה ארוכה מדי בשבילי. אפשר לקצר?",
  rateLimited: "שאלתם אותי הרבה בשעה האחרונה ואני צריך הפסקה. אפשר לנסות שוב בעוד שעה, ואם זה דחוף, שאלו את מי ששלח לכם את הקישור.",
  dailyLimit: "עניתי היום על הרבה שאלות ואני צריך הפסקה עד מחר. בינתיים אפשר לשאול את מי ששלח לכם את הקישור.",
  busy: "אני עמוס כרגע. נסו שוב בעוד כמה דקות, ואם זה דחוף, שאלו את מי ששלח לכם את הקישור.",
  // No hour in these two: the provider's documented reset time did not hold on this account (D27).
  allowanceSpent: "עניתי על כל השאלות שאני יכול כרגע. נסו שוב מחר, ובינתיים אפשר לשאול את מי ששלח לכם את הקישור.",
  allowanceAlert: "⚠️ המכסה היומית החינמית של המודלים נגמרה, והבוט לא עונה עד שהיא מתחדשת. מי ששואל מקבל הודעה על כך.",
  unavailable: "אני לא עובד כרגע בגלל תקלה, וכבר דיווחתי עליה. בינתיים אפשר לשאול את מי ששלח לכם את הקישור.",
  failed: "משהו השתבש אצלי. נסו שוב בעוד רגע.",
  remindersKept: "שינויים בתזכורות נשמרו: ‎/reminders",
  unanswered: "(לא נענה בגלל תקלה)",
  weak: "(על התשובה הזו פחות כדאי לסמוך. פרטים חשובים, כמו שעות, כדאי לוודא.)",
  done: "✓ בוצע",
  ackSaved: "נרשם ✓",
  ackUnknown: "התזכורת הזו כבר לא פעילה.",
  // Written by the server, never by a model: the proof that a reminder was really saved or cancelled.
  reminderSaved: "✓ נשמרה תזכורת",
  reminderCancelled: "✓ בוטלה תזכורת",
  // Said when a model's reply held nothing but an imitation of the two lines above.
  nothingSaid: "לא הצלחתי לנסח תשובה. אם ביקשתם תזכורת, אפשר לבדוק מה נשמר:\n‎/reminders",
  lateAckHint: "אם זה נעשה, אפשר עדיין לסמן כאן.",
  ownerOnly: "את הפקודה הזו יכול לשלוח רק מי שהקים את העוזר.",
  groupOnly: "הפקודה הזו מיועדת לקבוצה.",
  groupAlways: "מעכשיו אני עונה לכל הודעה בקבוצה הזו, בלי תיוג. לחזור לתיוג בלבד: ‎/mention\nאם אני לא מגיב להודעות רגילות, צריך להפוך אותי למנהל בקבוצה, כי בלי זה טלגרם לא מעביר לי אותן. כדאי לכבות לי שם את כל ההרשאות: אני לא צריך אף אחת מהן.",
  groupMention: "חזרתי לענות בקבוצה הזו רק כשמתייגים אותי או משיבים להודעה שלי.",
  noDocs: "עוד לא הועלה מסמך.",
  docReceived: "קיבלתי את הקובץ. אני הופך אותו לדף עובדות; זה לוקח עד כמה דקות ואודיע כשיהיה מוכן.",
  docUnsupported: "אני יודע לקרוא קובצי טקסט (txt, md) וטקסט שמדביקים בעמוד הניהול.",
  docNoPdf: "כרגע אני לא קורא PDF: המודלים שאני עובד איתם לא קוראים PDF בעברית בצורה אמינה. אפשר להעתיק את הטקסט מהקובץ ולהדביק אותו בעמוד הניהול, או להעלות קובץ טקסט.",
  docTooBig: "הקובץ גדול מדי (עד 10MB).",
  docTooMany: "יש כבר יותר מדי מסמכים. מוחקים אחד בעמוד הניהול ואז מעלים.",
  stillWorking: "אני עוד עובד על השאלות הקודמות. רגע ואענה.",
};

interface Question {
  chatId: number;
  messageId: number;
  isGroup: boolean;
  sender: string;
  question: string;
  /** When the question arrived. Missing on rows queued by an older version. */
  at?: number;
}

/** Answers in the chat a message came from; `keys` shows or removes the ready-made questions. */
type Reply = (body: string, extra?: { keys?: string[] | null }) => Promise<unknown>;

/** "workers-ai:@cf/google/gemma-x" becomes "gemma-x": the model's own name, without provider or path. */
const shortEngine = (id: string) => id.replace(/^.*[:/]/, "").slice(0, 60);

export interface AskResult {
  ok: boolean;
  text: string;
  /** Server time of the answer, so the page can tell an answer given before the documents changed. */
  at?: number;
  /** Which model answered, as a short name. Only the owner's page is told (D29). */
  engine?: string;
}

function displayName(user: TgUser | undefined): string {
  return cleanName(user?.first_name ?? "");
}

function cleanName(name: string): string {
  return name.replace(/\s+/g, " ").trim().slice(0, 40) || "מישהו";
}

/** Names and titles are chosen by the other side: flattened so they cannot fake extra lines in an alert. */
const flat = (text: string) => text.replace(/\s+/g, " ").slice(0, 60);

/** One reminder as `/reminders` shows it, and as the receipt under an answer does. */
function reminderRow(r: { id: number; text: string; needs_ack: number | boolean }, schedule: Schedule): string {
  return `#${r.id} · ${describeSchedule(schedule)}${r.needs_ack ? " · עם אישור" : ""}\n${r.text}`;
}

/**
 * Only the server should write a receipt line. A model's line whose first words are a receipt's
 * (whatever marks, bullets or invisible characters come before or between them) is dropped, so
 * a reminder that was never saved does not look saved. Look-alikes in other words still pass:
 * the proof of a reminder is /reminders, and the help text says so.
 */
function withoutForgedReceipts(text: string): string {
  // The words of a receipt, without its check mark: compared letters to letters.
  const words = (line: string) => line.replace(/[\p{Cf}\ufe00-\ufe0f]/gu, "").replace(/^[^\p{L}]+/u, "").replace(/\s+/g, " ");
  const receipts = [words(TEXT.reminderSaved), words(TEXT.reminderCancelled)];
  return text
    .split("\n")
    .filter((line) => !receipts.some((r) => words(line).startsWith(r)))
    .join("\n")
    .trim();
}

function messageIds(d: DeliveryRow): number[] {
  return d.message_ids.split(",").filter(Boolean).map(Number);
}

function documentView(d: DocumentRow) {
  return {
    id: d.id, title: d.title, sourceName: d.source_name, status: d.status, sheet: d.sheet, review: d.review,
    error: d.error, engine: d.engine, active: d.active === 1, chars: d.sheet.length, updatedAt: d.updated_at,
  };
}

export class FamilyBot extends DurableObject<Env> {
  private readonly store: Store;
  private readonly tg: Telegram | null;
  private dueQueue: Promise<void> = Promise.resolve();
  private inboxQueue: Promise<void> = Promise.resolve();
  private ingestQueue: Promise<void> = Promise.resolve();
  private systemCache = new Map<string, string>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new Store(ctx.storage.sql);
    // The browser page works on its own; Telegram is optional until its token is set.
    this.tg = env.TELEGRAM_BOT_TOKEN ? new Telegram(env.TELEGRAM_BOT_TOKEN) : null;
  }

  private engines(spec: string): Engine[] {
    return parseChain(spec, { GEMINI_API_KEY: this.env.GEMINI_API_KEY, AI: this.env.AI as unknown as WorkersAiBinding | undefined });
  }

  /**
   * Engines that can read a PDF itself. Pulling the text out first was tried and dropped:
   * for Hebrew it scrambled the order of words and numbers, and the sheet built from it was wrong.
   */
  private pdfEngines(): Engine[] {
    return this.engines(this.env.INGEST_CHAIN).filter((e) => e.readsFiles);
  }

  /** Why this file cannot be taken, or null when it can. */
  private unsupported(mime: string, name: string): string | null {
    if (!isSupported(mime, name)) return TEXT.docUnsupported;
    if (!isPlainText(mime, name) && !this.pdfEngines().length) return TEXT.docNoPdf;
    return null;
  }

  /**
   * The two access codes, or nothing at all when they are not safe to use: a missing, short (under
   * eight characters, the owner's ruling of 2026-12-18) or
   * oddly-formed code, or the same value for both (which would make every family member the owner).
   * The dashboard accepts anything, so this is the only place the rules are enforced.
   * Any printable ASCII character without spaces is allowed (the owner's ruling); a code that is to
   * travel inside an invite link should keep to letters, digits, "-" and "_", which survive in a URL.
   */
  private codes(): { join: string; admin: string } | null {
    return this.checkCodes().codes;
  }

  /** The codes when usable, otherwise what is wrong with them, in words the owner can act on. */
  private checkCodes(): { codes: { join: string; admin: string } | null; problem: string } {
    // A space or line break picked up while pasting into the dashboard is not part of the code.
    const join = (this.env.JOIN_CODE ?? "").trim();
    const admin = (this.env.ADMIN_CODE ?? "").trim();
    const shape = /^[\x21-\x7e]{8,64}$/;
    const problems: string[] = [];
    for (const [name, value] of [["JOIN_CODE", join], ["ADMIN_CODE", admin]] as const) {
      if (!value) problems.push(`הסוד ${name} לא מוגדר`);
      else if (!shape.test(value)) problems.push(`הסוד ${name} לא תקין (8 עד 64 תווים באנגלית, בלי רווחים)`);
    }
    if (!problems.length && join === admin) problems.push("שני הקודים זהים");
    if (!problems.length) return { codes: { join, admin }, problem: "" };
    log("codes_misconfigured", { problems: problems.length });
    return { codes: null, problem: problems.join("; ") };
  }

  private get tz(): string {
    return this.env.TIMEZONE || "Asia/Jerusalem";
  }

  // --- entry points -------------------------------------------------------

  async handleUpdate(update: TgUpdate): Promise<void> {
    if (!this.tg || typeof update?.update_id !== "number") return;
    if (!this.store.claimUpdate(update.update_id, Date.now())) return;
    try {
      if (update.callback_query) await this.onCallback(update.callback_query);
      else if (update.message) await this.onMessage(update.message);
    } catch (err) {
      log("update_failed", { update_id: update.update_id, error: String(err) });
    }
  }

  /** Called every minute by the cron trigger; alarms normally get there first. */
  async tick(): Promise<void> {
    await this.work();
  }

  override async alarm(): Promise<void> {
    await this.work();
  }

  /** Everything that happens without someone waiting on a request. The three run side by side. */
  private async work(): Promise<void> {
    await Promise.all([this.runDue(), this.runInbox(), this.runIngest()]);
    await this.scheduleAlarm();
  }

  private queued(current: Promise<void>, job: () => Promise<void>, name: string): Promise<void> {
    return current.then(job).catch((err) => log(`${name}_failed`, { error: String(err) }));
  }

  // --- the owner ----------------------------------------------------------

  private get ownerChatId(): number | undefined {
    const v = this.store.getSetting("owner_chat_id");
    return v ? Number(v) : undefined;
  }

  /**
   * Tells the owner about something they cannot see otherwise: recorded for the page's owner
   * screen, and sent to their Telegram chat when there is one. At most once per kind per hour.
   */
  private async notifyOwner(kind: string, body: string): Promise<void> {
    const key = `notified:${kind}`;
    const now = Date.now();
    if (now - Number(this.store.getSetting(key) ?? 0) < HOUR) return;
    this.store.setSetting(key, String(now));
    this.store.addEvent(body, now);
    const owner = this.ownerChatId;
    if (owner === undefined || !this.tg) return;
    await this.tg.sendMessage(owner, body).catch((err) => log("owner_notify_failed", { kind, error: String(err) }));
  }

  // --- answering (shared by Telegram and the browser) ---------------------

  private system(canRemind: boolean): string {
    const key = `${this.store.docsVersion()}:${canRemind}`;
    let system = this.systemCache.get(key);
    if (!system) {
      system = buildSystem(this.store.activeSheets(), this.tz, canRemind);
      this.systemCache.clear();
      this.systemCache.set(key, system);
    }
    return system;
  }

  /** Why a question may not go to a model right now, or null when it may. */
  private refusal(chatId: number, question: string, now: number): string | null {
    if (question.length > LIMITS.maxQuestionChars) return TEXT.tooLong;
    if (this.store.inboxPending(chatId) >= LIMITS.pendingPerChat) return TEXT.stillWorking;
    if (this.store.usageSince(now - HOUR, chatId) >= LIMITS.questionsPerChatHour) return TEXT.rateLimited;
    if (this.store.usageSince(now - DAY) >= LIMITS.questionsPerDay) return TEXT.dailyLimit;
    return null;
  }

  /** `askedAt`: when the question arrived. "Today" is that moment, even when the answer comes after midnight. */
  private async ask(chatId: number, sender: string, question: string, canRemind: boolean, askedAt?: number): Promise<AskResult> {
    const now = Date.now();
    const asked = askedAt ?? now;
    const local = localParts(asked, this.tz);
    const [y, mo, d] = local.date.split("-");
    // The opening bracket is the system's; a question may not start with one of its own.
    const userText = `[היום ${describeInstant(asked, this.tz).split(" ").slice(0, 2).join(" ")} ${d}.${mo}.${y}, השעה ${local.time}] ${sender}: ${question.replace(/^[\s\[]+/, "")}`;
    const history = this.store.recentMessages(chatId, LIMITS.historyMessages, now - LIMITS.historyWindow);
    // The question and its answer are stored together when the turn ends, so that two questions
    // asked at the same time (the browser page allows it) never end up with swapped answers.
    const record = (reply: string) => {
      this.store.addMessage(chatId, "user", userText, now);
      this.store.addMessage(chatId, "assistant", reply, Date.now());
    };

    const tools = canRemind ? this.reminderTools(chatId, sender) : null;
    const engines = this.engines(this.env.MODEL_CHAIN);
    try {
      const { value, engine } = await withFallback(engines, now + LIMITS.answerDeadline, LIMITS.answerAttempt, (e, timeoutMs) =>
        answer({ engine: e, system: this.system(canRemind), history, userText, handlers: tools?.handlers ?? null, timeoutMs }),
      );
      const receipts = tools?.receipts() ?? [];
      // Where reminders exist, an imitation of a receipt is taken out before anything is kept or sent:
      // left in the stored conversation, a later turn could read it back and repeat it.
      const said = tools ? withoutForgedReceipts(value.text) || (receipts.length ? "" : TEXT.nothingSaid) : value.text;
      record(said || TEXT.nothingSaid);
      log("answered", { chat: chatId, engine: engine.id, ms: Date.now() - now, ...value.usage });
      // What was really saved or cancelled, in the server's words. Added to what is sent and never to
      // the stored conversation: a model that read receipts back would learn to write them itself.
      const text = [...(said ? [said] : []), ...(engine.weak ? [TEXT.weak] : []), ...receipts].join("\n\n");
      return { ok: true, text, engine: engine.id };
    } catch (err) {
      let apology = TEXT.failed;
      if (err instanceof ChainExhausted) {
        apology = err.needsOwner ? TEXT.unavailable : err.allowanceSpent ? TEXT.allowanceSpent : TEXT.busy;
        if (err.allowanceSpent) {
          await this.notifyOwner("allowance_spent", TEXT.allowanceAlert);
        }
        if (err.needsOwner) {
          await this.notifyOwner("engines_broken", "⚠️ הבוט לא מצליח לפנות לאף מודל. בדרך כלל זה מפתח API שגוי או חסר, או שם מודל שכבר לא קיים. הפרטים ביומן של Cloudflare.");
        }
      } else {
        log("ask_failed", { error: String(err) });
      }
      // Keep turns paired, and do not leave the person guessing whether a reminder was saved.
      record(TEXT.unanswered);
      return { ok: false, text: tools?.changed() ? `${apology}\n${TEXT.remindersKept}` : apology };
    } finally {
      // The model may have created or cancelled reminders even if the turn then failed.
      await this.scheduleAlarm();
    }
  }

  // --- Telegram: messages -------------------------------------------------

  private async onMessage(msg: TgMessage): Promise<void> {
    const tg = this.tg!;
    if (msg.migrate_to_chat_id !== undefined) {
      this.store.migrateChat(msg.chat.id, msg.migrate_to_chat_id, Date.now(), LIMITS.staleAfter);
      log("chat_migrated", { from: msg.chat.id, to: msg.migrate_to_chat_id });
      return;
    }
    if (!msg.from || msg.from.is_bot || msg.chat.type === "channel") return;
    const chatId = msg.chat.id;
    // Only for a chat that has joined: a stranger's message makes the bot do nothing at all.
    if (this.store.isAuthorized(chatId)) await this.syncMenu();
    const isGroup = msg.chat.type !== "private";
    const now = Date.now();
    const text = msg.text?.trim() ?? "";
    const reply: Reply = (body, extra = {}) => tg.sendMessage(chatId, body, { ...(isGroup ? { replyTo: msg.message_id } : {}), ...extra });

    const command = /^\/([a-z_]+)(?:@(\w+))?(?:\s+([\s\S]*))?$/i.exec(text);
    if (command) {
      const [, name, target, arg] = command;
      if (target && target.toLowerCase() !== (await this.botUsername()).toLowerCase()) return;
      await this.onCommand(msg, name!.toLowerCase(), (arg ?? "").trim(), reply);
      return;
    }

    // Strangers get no reply and never reach a model.
    if (!this.store.isAuthorized(chatId)) return;

    if (msg.document) {
      // Only the owner, in their private chat, can add to what the bot knows.
      if (chatId === this.ownerChatId) await reply(await this.acceptTelegramDocument(msg));
      return;
    }

    if (!msg.text) {
      // A group that answers every message says so to a recording or a picture too; a sticker, a
      // service message, and anything in a group that answers only when tagged, get no reply.
      const media = !!(msg.voice || msg.audio || msg.video_note || msg.video || msg.photo);
      if (!isGroup || (media && this.groupAlways(chatId))) await reply(TEXT.textOnly);
      return;
    }

    let question = text;
    if (isGroup) {
      const addressed = await this.addressedInGroup(msg, this.groupAlways(chatId));
      if (addressed === null) return;
      question = addressed;
    }
    if (!question) return;
    const refusal = this.refusal(chatId, question, now);
    if (refusal) {
      await reply(refusal);
      if (refusal === TEXT.dailyLimit) {
        await this.notifyOwner("daily_limit", `⚠️ הבוט הגיע למכסה היומית (${LIMITS.questionsPerDay} שאלות ב‑24 שעות) והפסיק לענות עד שתתפנה.`);
      }
      return;
    }

    // Answering can take a minute, longer than Telegram waits for a webhook reply:
    // the question is written down here and answered from the alarm.
    // Counted now, with the check, so a burst cannot slip past the limits while earlier questions wait.
    this.store.recordUsage(chatId, now);
    const q: Question = { chatId, messageId: msg.message_id, isGroup, sender: displayName(msg.from), question, at: now };
    this.store.pushInbox(chatId, q, now);
    await this.ctx.storage.setAlarm(now);
  }

  private runInbox(): Promise<void> {
    this.inboxQueue = this.queued(this.inboxQueue, async () => {
      for (let q = this.store.takeInbox<Question>(); q; q = this.store.takeInbox<Question>()) {
        await this.answerQuestion(q);
      }
    }, "inbox");
    return this.inboxQueue;
  }

  private async answerQuestion(q: Question): Promise<void> {
    const tg = this.tg;
    if (!tg || !this.store.isAuthorized(q.chatId)) return;
    // "typing…" lasts about five seconds, so it is renewed while the model works.
    let finished!: () => void;
    const done = new Promise<void>((resolve) => (finished = resolve));
    let working = true;
    const typing = (async () => {
      while (working) {
        await tg.sendTyping(q.chatId).catch(() => undefined);
        await Promise.race([done, new Promise((resolve) => setTimeout(resolve, 4500))]);
      }
    })();
    let result: AskResult;
    try {
      result = await this.ask(q.chatId, q.sender, q.question, true, q.at);
    } finally {
      working = false;
      finished();
      await typing;
    }
    // In the owner's own chat the answer ends with the model that gave it, as on the owner's page (D29).
    // Never in a group, where everyone would read it, and never in anyone else's chat.
    const by = !q.isGroup && q.chatId === this.ownerChatId && result.engine ? `\n\n(${shortEngine(result.engine)})` : "";
    const send = () => tg.sendMessage(q.chatId, result.text + by, q.isGroup ? { replyTo: q.messageId } : {});
    try {
      await send();
    } catch (err) {
      log("send_failed", { chat: q.chatId, error: String(err) });
      // The conversation already holds this answer, so losing it here would be silent: once more.
      // Not when the bot was removed or the request is wrong (400, 403), and not when Telegram asks
      // for a longer wait than the queue can spare: sending early would only lengthen that wait.
      const tgErr = err instanceof TelegramError ? err : undefined;
      const asked = tgErr?.retryAfter !== undefined ? tgErr.retryAfter * 1000 : LIMITS.answerResend;
      if (tgErr?.status === 400 || tgErr?.status === 403 || asked > LIMITS.answerResendMax) return;
      await this.pause(asked);
      await send().catch((again) => log("send_failed", { chat: q.chatId, retry: true, error: String(again) }));
    }
  }

  /** A wait between two tries. A method of its own so a test can skip the wait. */
  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Registers the list Telegram shows when someone types "/" (D38). Done by the bot itself, once
   * per version of the list and again when the owner changes, so nobody has to do it by hand.
   * Everyone sees the three everyday commands; group administrators also see the group ones (only
   * the owner can use them); the owner's own chat also lists the owner's.
   */
  private async syncMenu(): Promise<void> {
    const owner = this.ownerChatId;
    const state = `${MENU_VERSION}:${owner ?? ""}`;
    if (this.store.getSetting("menu") === state) return;
    // Marked first: a failure is logged and tried again only with the next version or owner, never on every message.
    this.store.setSetting("menu", state);
    const tg = this.tg!;
    try {
      await tg.call("setMyCommands", { commands: MENU.everyone });
      await tg.call("setMyCommands", { commands: [...MENU.everyone, ...MENU.group], scope: { type: "all_chat_administrators" } });
      if (owner !== undefined) {
        await tg.call("setMyCommands", { commands: [...MENU.everyone, ...MENU.owner], scope: { type: "chat", chat_id: owner } });
      }
      log("menu_set", { owner: owner !== undefined });
    } catch (err) {
      log("menu_failed", { error: String(err) });
    }
  }

  private groupAlways(chatId: number): boolean {
    return this.store.getSetting(`group_always:${chatId}`) === "1";
  }

  /** The ready-made questions fit wherever a plain message is answered: a private chat, or an "always" group. */
  private quickKeys(msg: TgMessage): { keys?: string[] } {
    return msg.chat.type === "private" || this.groupAlways(msg.chat.id) ? { keys: QUICK_QUESTIONS } : {};
  }

  /**
   * In a group, answer only when mentioned or replied to, unless the owner switched this group to
   * "always" (a group kept for the bot alone, D32). Returns the question, or null to stay quiet.
   */
  private async addressedInGroup(msg: TgMessage, always = false): Promise<string | null> {
    const text = msg.text ?? "";
    const username = (await this.botUsername()).toLowerCase();
    let question = text;
    let mentioned = false;
    for (const e of [...(msg.entities ?? [])].reverse()) {
      if (e.type !== "mention") continue;
      if (text.slice(e.offset, e.offset + e.length).toLowerCase() !== `@${username}`) continue;
      mentioned = true;
      question = question.slice(0, e.offset) + question.slice(e.offset + e.length);
    }
    const repliedToBot = msg.reply_to_message?.from?.id === this.tg!.botId;
    return mentioned || repliedToBot || always ? question.replace(/\s+/g, " ").trim() : null;
  }

  private async botUsername(): Promise<string> {
    let username = this.store.getSetting("bot_username");
    if (!username) {
      username = (await this.tg!.getMe()).username ?? "";
      if (username) this.store.setSetting("bot_username", username);
    }
    return username;
  }

  // --- Telegram: commands -------------------------------------------------

  private async onCommand(
    msg: TgMessage,
    name: string,
    arg: string,
    reply: Reply,
  ): Promise<void> {
    const chatId = msg.chat.id;
    const authorized = this.store.isAuthorized(chatId);

    // The invite links (t.me/<bot>?start=<code> and ?startgroup=<code>) arrive as "/start <code>".
    if (name === "join" || (name === "start" && arg)) return this.onJoin(msg, arg, authorized, reply);
    if (name === "start") {
      if (authorized) await reply(TEXT.help, this.quickKeys(msg));
      // A stranger is told once that the bot is private, then ignored.
      else if (this.store.firstContact(chatId, msg.chat.type)) await reply(TEXT.private);
      return;
    }
    if (!authorized) return;

    if (name === "help") return void (await reply(TEXT.help, this.quickKeys(msg)));
    if (name === "reminders") return void (await reply(this.listReminders(chatId)));
    if (name === "forget") {
      this.store.clearHistory(chatId);
      return void (await reply(TEXT.forgot));
    }
    if (name === "always" || name === "mention") {
      // The owner is known by the private chat that holds the owner's code; in Telegram that id is the person's own.
      if (msg.from?.id === undefined || msg.from.id !== this.ownerChatId) return void (await reply(TEXT.ownerOnly));
      if (msg.chat.type === "private") return void (await reply(TEXT.groupOnly));
      this.store.setSetting(`group_always:${chatId}`, name === "always" ? "1" : "0");
      log("group_mode", { chat: chatId, always: name === "always" });
      return void (await reply(name === "always" ? TEXT.groupAlways : TEXT.groupMention, { keys: name === "always" ? QUICK_QUESTIONS : null }));
    }
    if (name === "chats" || name === "revoke" || name === "allow" || name === "docs") {
      if (chatId !== this.ownerChatId) return void (await reply(TEXT.ownerOnly));
      if (name === "chats") return void (await reply(this.listChats()));
      if (name === "docs") return void (await reply(this.listDocuments()));
      const target = Number(arg);
      if (!arg || !Number.isInteger(target)) return void (await reply("שימוש: ‎/revoke או ‎/allow ואחריו מספר הצ'אט מתוך ‎/chats"));
      if (target === chatId) return void (await reply("אי אפשר לנתק את הצ'אט של בעל הבוט."));
      if (name === "allow") {
        return void (await reply(this.store.unban(target) ? `${target} יכול להצטרף שוב עם הקישור.` : "הצ'אט הזה לא חסום."));
      }
      const ok = this.store.revoke(target, Date.now());
      await this.scheduleAlarm();
      return void (await reply(ok ? `נותק ונחסם: ${target}. התזכורות שלו בוטלו. להחזיר: ‎/allow ${target}` : "לא מצאתי צ'אט מחובר עם המספר הזה."));
    }
  }

  private async onJoin(msg: TgMessage, code: string, authorized: boolean, reply: Reply): Promise<void> {
    const chatId = msg.chat.id;
    const now = Date.now();
    const isPrivate = msg.chat.type === "private";
    // The owner's code works only in a private chat, and makes that chat the owner whenever it is used.
    const codes = this.codes();
    const asOwner = isPrivate && !!codes && !!code && (await secretsEqual(code, codes.admin));
    if (authorized && !asOwner) return void (await reply(TEXT.alreadyJoined));
    // A chat the owner revoked stays out, even with the code. Wrong guesses get no reply.
    if (!asOwner && this.store.isBanned(chatId)) return;
    if (!this.store.mayTryJoin(chatId, now, LIMITS.joinAttemptsPerChatHour)) return;
    // The owner connects a group by sending /join there, so the family code is never written in a group (D35).
    const byOwner = !isPrivate && !code && msg.from?.id !== undefined && msg.from.id === this.ownerChatId;
    if (!asOwner && !byOwner && (!codes || !code || !(await secretsEqual(code, codes.join)))) {
      this.store.recordJoinFailure(chatId, now);
      log("join_rejected", { chat: chatId });
      if (this.store.joinAttemptsSince(now - DAY) >= LIMITS.joinAttemptsAlert) {
        await this.notifyOwner("join_attempts", "⚠️ הרבה ניסיונות הצטרפות כושלים לבוט ביממה האחרונה. אם זה לא אתם, מישהו מנסה לנחש את הקוד.");
      }
      return;
    }
    this.store.authorize(chatId, msg.chat.type, msg.chat.title ?? null, now);
    log("join_accepted", { chat: chatId, kind: msg.chat.type, owner: asOwner });

    if (asOwner) {
      const previous = this.ownerChatId;
      this.store.setSetting("owner_chat_id", String(chatId));
      await this.syncMenu();
      this.store.addEvent(`בעלות הבוט בטלגרם נקבעה לצ'אט של "${displayName(msg.from)}".`, now);
      if (previous !== undefined && previous !== chatId) {
        // Never rate-limited: the previous owner must hear about this.
        await this.tg!
          .sendMessage(previous, `⚠️ בעלות הבוט עברה לצ'אט אחר ("${displayName(msg.from)}") באמצעות קוד הבעלים.\nאם זה לא אתם: להחליף מיד את הסוד ADMIN_CODE ולפרוס מחדש.`)
          .catch((err) => log("owner_notify_failed", { kind: "owner_moved", error: String(err) }));
      }
      return void (await reply(`${TEXT.joined}\n\n${TEXT.owner}`, this.quickKeys(msg)));
    }
    await reply(isPrivate ? TEXT.joined : TEXT.joinedGroup, this.quickKeys(msg));
    const owner = this.ownerChatId;
    if (owner !== undefined && owner !== chatId) {
      const title = flat(msg.chat.title ?? "");
      const what = isPrivate ? `צ'אט פרטי של "${displayName(msg.from)}"` : `הקבוצה "${title}" (צירף: "${displayName(msg.from)}")`;
      // Every join is reported, so this bypasses the hourly limit on owner alerts.
      await this.tg!
        .sendMessage(owner, `הצטרף לבוט: ${what}.\nלא מכירים? ‎/revoke ${chatId}`)
        .catch((err) => log("owner_notify_failed", { kind: "join", error: String(err) }));
    }
  }

  private listChats(): string {
    const chats = this.store
      .authorizedChats()
      .map((c) => `${c.chat_id} · ${c.kind === "private" ? "פרטי" : `קבוצה: ${c.title ?? ""}`}${c.chat_id === this.ownerChatId ? " · בעלים" : ""}`);
    const web = this.store.webSessions().map((s) => `דפדפן: ${s.name}${s.role === "admin" ? " · ניהול" : ""}`);
    return [...chats, ...web].join("\n");
  }

  private listDocuments(): string {
    const docs = this.store.documents();
    if (!docs.length) return TEXT.noDocs;
    const status = { processing: "בעיבוד", ready: "מוכן", failed: "נכשל" };
    return docs
      .map((d) => `#${d.id} · ${d.title} · ${status[d.status]}${d.status === "ready" && !d.active ? " (כבוי)" : ""}${d.review ? " · יש הערות בדיקה" : ""}`)
      .join("\n");
  }

  // --- documents ----------------------------------------------------------

  private async acceptTelegramDocument(msg: TgMessage): Promise<string> {
    const file = msg.document!;
    const name = file.file_name ?? "document";
    const mime = file.mime_type ?? "";
    const refusal = this.unsupported(mime, name);
    if (refusal) return refusal;
    if ((file.file_size ?? 0) > LIMITS.uploadBytes) return TEXT.docTooBig;
    if (this.store.documents().length >= LIMITS.documents) return TEXT.docTooMany;
    const now = Date.now();
    // The file itself is fetched when it is processed; Telegram keeps it for us.
    this.store.createDocument({
      title: cleanTitle(msg.caption ?? name), name, mime, bytes: file.file_size ?? 0, tgFileId: file.file_id, now,
    });
    await this.ctx.storage.setAlarm(now);
    return TEXT.docReceived;
  }

  private runIngest(): Promise<void> {
    this.ingestQueue = this.queued(this.ingestQueue, async () => {
      for (const doc of this.store.documentsToProcess(Date.now())) await this.processDocument(doc);
    }, "ingest");
    return this.ingestQueue;
  }

  /** `asIs`: a text file, used exactly as written. Otherwise the content still has to be rewritten into a sheet. */
  private async loadSource(doc: DocumentRow): Promise<{ source: SourceFile; asIs: boolean }> {
    const parts = doc.tg_file_id && this.tg ? [await this.tg.downloadFile(doc.tg_file_id)] : this.store.readChunks(doc.id);
    if (!parts.length) throw new Error("source_missing");
    // Telegram's stated size can be missing; the real size is checked here.
    const size = parts.reduce((n, p) => n + p.byteLength, 0);
    if (size > LIMITS.uploadBytes) throw new Error("source_too_big");
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const p of parts) {
      bytes.set(new Uint8Array(p), at);
      at += p.byteLength;
    }
    if (isPlainText(doc.source_mime, doc.source_name)) {
      return { source: { name: doc.source_name, mime: doc.source_mime, text: new TextDecoder().decode(bytes) }, asIs: true };
    }
    return { source: { name: doc.source_name, mime: "application/pdf", base64: toBase64(parts) }, asIs: false };
  }

  private async processDocument(doc: DocumentRow): Promise<void> {
    const started = Date.now();
    const fail = async (reason: string, human: string) => {
      this.store.documentFailed(doc.id, human, Date.now());
      log("document_failed", { doc: doc.id, reason });
      await this.notifyOwner(`doc:${doc.id}`, `⚠️ לא הצלחתי לעבד את המסמך "${doc.title}": ${human}`);
    };

    let source: SourceFile;
    let asIs: boolean;
    try {
      ({ source, asIs } = await this.loadSource(doc));
    } catch (err) {
      return fail(String(err), "לא הצלחתי לקרוא את הקובץ. נסו להעלות אותו שוב.");
    }

    // A text file is the owner's own wording: it is used as written, with nothing to mistranscribe.
    if (asIs) {
      const sheet = (source.text ?? "").trim();
      if (!sheet) return fail("empty", "הקובץ ריק.");
      if (sheet.length > MAX_SHEET_CHARS) return fail("too_long", "הקובץ ארוך מדי.");
      const fits = this.store.activeChars(doc.id) + sheet.length <= LIMITS.activeChars;
      this.store.documentReady(doc.id, sheet, "", null, fits, Date.now());
      await this.notifyOwner(`doc:${doc.id}`, `המסמך "${doc.title}" נטען כמו שהוא (${sheet.length.toLocaleString("en")} תווים)${fits ? " ואני עונה לפיו." : ", אבל הוא כבוי: יחד עם שאר המסמכים זה יותר מדי טקסט. מכבים או מוחקים מסמך אחר ואז מדליקים אותו."}`);
      return;
    }

    const engines = this.pdfEngines();
    if (!engines.length) return fail("no_pdf_engine", TEXT.docNoPdf);
    let sheet: string;
    let engine: Engine;
    try {
      ({ value: sheet, engine } = await withFallback(engines, started + LIMITS.ingestDeadline, LIMITS.ingestAttempt, (e, timeoutMs) =>
        rewriteAsSheet(e, source, timeoutMs),
      ));
    } catch (err) {
      if (!(err instanceof ChainExhausted)) return fail(String(err), "המסמך ארוך או חריג מדי בשביל המודל. אפשר לפצל אותו לכמה קבצים.");
      if (doc.attempts + 1 >= LIMITS.ingestAttempts) return fail("engines", "המודלים לא היו זמינים במשך זמן רב. נסו להעלות שוב מאוחר יותר.");
      // Free models come and go: wait a little longer each time.
      this.store.documentRetry(doc.id, Date.now() + Math.min(2 ** doc.attempts, 30) * MINUTE, "המודלים עמוסים, מנסה שוב");
      return;
    }
    if (!sheet.trim()) return fail("empty_sheet", "לא הצלחתי לחלץ טקסט מהקובץ. אם זה PDF סרוק, נסו קובץ עם טקסט.");
    if (sheet.length > MAX_SHEET_CHARS) return fail("too_long", "דף העובדות יצא ארוך מדי. אפשר לפצל את המסמך.");

    // A second look, by whichever engine answers, at whether the rewrite stayed true to the source.
    let review: string | null = null;
    try {
      ({ value: review } = await withFallback(engines, started + LIMITS.ingestDeadline, LIMITS.ingestAttempt, (e, timeoutMs) =>
        reviewSheet(e, source, sheet, timeoutMs),
      ));
    } catch {
      log("document_review_skipped", { doc: doc.id });
    }

    const fits = this.store.activeChars(doc.id) + sheet.length <= LIMITS.activeChars;
    this.store.documentReady(doc.id, sheet.trim(), review, engine.id, fits, Date.now());
    log("document_ready", { doc: doc.id, engine: engine.id, chars: sheet.length, reviewed: review !== null, clean: review === "" });
    const verdict =
      review === null ? "לא הצלחתי להריץ בדיקה מול המקור, אז כדאי לעבור עליו."
      : review === "" ? "בדיקה מול המקור לא מצאה הבדלים."
      : "בדיקה מול המקור מצאה הערות. כדאי לעבור עליהן בעמוד הניהול לפני שסומכים עליו.";
    const use = fits ? "ואני עונה לפיו." : "אבל הוא כבוי: יחד עם שאר המסמכים זה יותר מדי טקסט.";
    await this.notifyOwner(`doc:${doc.id}`, `המסמך "${doc.title}" הפך לדף עובדות (${sheet.length.toLocaleString("en")} תווים) ${use}\n${verdict}`);
  }

  // --- the browser page ---------------------------------------------------

  /**
   * Signs a browser in with the family code or the owner's code. Returns the session token for
   * the cookie, or why not: the bot is not set up, too many wrong tries, or a wrong code.
   */
  async webLogin(code: string, name: string, clientKey: string): Promise<
    { token: string; role: "admin" | "member"; name: string } | { error: "setup" | "limited" | "wrong"; detail?: string }
  > {
    const now = Date.now();
    const { codes, problem } = this.checkCodes();
    // Nobody can get in until the owner fixes the secrets, so say what is wrong; a try made meanwhile is not held against anyone.
    if (!codes) return { error: "setup", detail: problem };
    // Failed tries are limited per client address, hashed down to a number.
    const key = -1 * (parseInt((await sha256Hex(`web:${clientKey}`)).slice(0, 12), 16) + 1);
    if (!this.store.mayTryJoin(key, now, LIMITS.joinAttemptsPerChatHour)) return { error: "limited" };
    const isAdmin = !!code && (await secretsEqual(code, codes.admin));
    const isMember = !!code && (await secretsEqual(code, codes.join));
    if (!isAdmin && !isMember) {
      this.store.recordJoinFailure(key, now);
      log("web_login_rejected");
      return { error: "wrong" };
    }
    const role = isAdmin ? "admin" : "member";
    const codeHash = await sha256Hex(`code:${code}`);
    // Sessions from an older code no longer count; when a role is full, the longest-unused session
    // makes room. A sign-in with the right code is never refused, so the owner cannot be shut out.
    this.store.revokeStaleWebSessions(role, codeHash, now);
    this.store.trimWebSessions(role, LIMITS.webSessions - 1, now);
    const token = randomToken();
    const clean = cleanName(name);
    const id = this.store.createWebSession(await sha256Hex(token), clean, role, codeHash, now);
    log("web_login", { session: id, role });
    // An owner sign-in is always reported; member sign-ins at most once an hour, so they cannot be used to spam.
    if (isAdmin) await this.notifyOwner(`web_admin:${id}`, `⚠️ כניסה למסך הניהול של הבוט מדפדפן ("${clean}"). אם זה לא אתם: להחליף מיד את הסוד ADMIN_CODE ולפרוס מחדש.`);
    else await this.notifyOwner("web_login", `נכנס לעמוד של הבוט מדפדפן: "${clean}". כל המחוברים: בעמוד הניהול.`);
    return { token, role, name: clean };
  }

  /** A session counts only while the code it signed in with is still the current one. */
  private async session(token: string) {
    if (!token) return undefined;
    const s = this.store.webSession(await sha256Hex(token), Date.now());
    if (!s) return undefined;
    const codes = this.codes();
    if (!codes) return undefined;
    const current = s.role === "admin" ? codes.admin : codes.join;
    return s.code_hash === (await sha256Hex(`code:${current}`)) ? s : undefined;
  }

  async webState(token: string): Promise<{ name: string; role: string; documents: number; canRead: boolean; docsChangedAt: number } | null> {
    const s = await this.session(token);
    if (!s) return null;
    return {
      name: s.name, role: s.role, documents: this.store.activeSheets().length,
      canRead: this.carersMayRead || s.role === "admin", docsChangedAt: this.store.docsChangedAt(),
    };
  }

  /** The owner's switch: may signed-in family members read the documents themselves? Off until he turns it on. */
  private get carersMayRead(): boolean {
    return this.store.getSetting("carers_read") === "1";
  }

  /**
   * The documents the bot answers from, as text, for reading when no model answers.
   * null: not signed in. "off": the owner has not allowed it. Only active, ready documents.
   */
  async webDocuments(token: string): Promise<{ title: string; text: string; updatedAt: number }[] | "off" | null> {
    const s = await this.session(token);
    if (!s) return null;
    if (!this.carersMayRead && s.role !== "admin") return "off";
    return this.store.activeSheets();
  }

  async adminSetCarersRead(token: string, on: boolean): Promise<boolean> {
    if (!(await this.admin(token))) return false;
    this.store.setSetting("carers_read", on ? "1" : "0");
    return true;
  }

  async webLogout(token: string): Promise<void> {
    if (token) this.store.revokeWebSessionByToken(await sha256Hex(token), Date.now());
  }

  /** null: not signed in. The browser waits for the answer on an open request. */
  /** Browser questions being answered right now, per conversation. In memory: a restart ends them anyway. */
  private webOpen = new Map<number, number>();

  async webAsk(token: string, question: string): Promise<AskResult | null> {
    const s = await this.session(token);
    if (!s) return null;
    const text = question.trim();
    if (!text) return { ok: false, text: "" };
    const chatId = WEB_CHAT_BASE + s.id;
    const now = Date.now();
    const refusal = this.refusal(chatId, text, now);
    if (refusal) return { ok: false, text: refusal };
    // The page lets a few questions wait at once; the same ceiling as a Telegram chat's queue.
    const open = this.webOpen.get(chatId) ?? 0;
    if (open >= LIMITS.pendingPerChat) return { ok: false, text: TEXT.stillWorking };
    this.store.recordUsage(chatId, now);
    this.webOpen.set(chatId, open + 1);
    try {
      const { engine, ...result } = await this.ask(chatId, s.name, text, false, now);
      // The model's name means something to the owner only; everyone else gets the answer alone.
      const by = s.role === "admin" && engine ? shortEngine(engine) : undefined;
      return { ...result, at: Date.now(), ...(by ? { engine: by } : {}) };
    } finally {
      const left = (this.webOpen.get(chatId) ?? 1) - 1;
      if (left > 0) this.webOpen.set(chatId, left);
      else this.webOpen.delete(chatId);
    }
  }

  private async admin(token: string): Promise<boolean> {
    return (await this.session(token))?.role === "admin";
  }

  async adminState(token: string) {
    const me = await this.session(token);
    if (me?.role !== "admin") return null;
    return {
      documents: this.store.documents().map(documentView),
      chats: this.store.authorizedChats().map((c) => ({ id: c.chat_id, kind: c.kind, title: c.title, owner: c.chat_id === this.ownerChatId })),
      sessions: this.store.webSessions().map((s) => ({ id: s.id, name: s.name, role: s.role, lastSeen: s.last_seen, self: s.id === me.id })),
      events: this.store.recentEvents(15),
      chars: { active: this.store.activeChars(), limit: LIMITS.activeChars },
      engines: { answer: this.engines(this.env.MODEL_CHAIN).map((e) => e.id), pdf: this.pdfEngines().length > 0 },
      carersRead: this.carersMayRead,
      usage: { today: this.store.usageSince(Date.now() - DAY), limit: LIMITS.questionsPerDay },
      telegram: this.tg !== null,
      limits: { uploadBytes: LIMITS.uploadBytes },
    };
  }

  async adminUpload(token: string, name: string, mime: string, data: ArrayBuffer): Promise<{ ok: boolean; error?: string }> {
    if (!(await this.admin(token))) return { ok: false, error: "forbidden" };
    const fileName = name.replace(/[\u0000-\u001f]/g, "").slice(0, 120) || "document";
    const refusal = this.unsupported(mime, fileName);
    if (refusal) return { ok: false, error: refusal };
    if (data.byteLength === 0) return { ok: false, error: "הקובץ ריק." };
    if (data.byteLength > LIMITS.uploadBytes) return { ok: false, error: TEXT.docTooBig };
    if (this.store.documents().length >= LIMITS.documents) return { ok: false, error: TEXT.docTooMany };
    const now = Date.now();
    const id = this.store.createDocument({ title: cleanTitle(fileName), name: fileName, mime, bytes: data.byteLength, now });
    const slice = 1024 * 1024;
    for (let seq = 0; seq * slice < data.byteLength; seq++) this.store.addChunk(id, seq, data.slice(seq * slice, (seq + 1) * slice));
    await this.ctx.storage.setAlarm(now);
    return { ok: true };
  }

  /** Text the owner typed or pasted: used as written, ready at once. */
  async adminAddText(token: string, title: string, text: string): Promise<{ ok: boolean; error?: string; note?: string }> {
    if (!(await this.admin(token))) return { ok: false, error: "forbidden" };
    const sheet = text.trim();
    if (!sheet) return { ok: false, error: "הטקסט ריק." };
    if (sheet.length > MAX_SHEET_CHARS) return { ok: false, error: "הטקסט ארוך מדי." };
    if (this.store.documents().length >= LIMITS.documents) return { ok: false, error: TEXT.docTooMany };
    const now = Date.now();
    const name = cleanTitle(title);
    const id = this.store.createDocument({ title: name, name: `${name}.txt`, mime: "text/plain", bytes: sheet.length, now });
    const fits = this.store.activeChars(id) + sheet.length <= LIMITS.activeChars;
    this.store.documentReady(id, sheet, "", null, fits, now);
    // Saved but switched off: the owner has to hear it, or the bot silently ignores the new text.
    return fits ? { ok: true } : { ok: true, note: "נשמר, אבל כבוי: כל המסמכים הפעילים יחד ארוכים מדי. אפשר לכבות מסמך אחר ואז להפעיל את זה." };
  }

  /** Saves an edit. Returns null when saved, otherwise what to tell the owner. */
  async adminSaveDocument(token: string, id: number, patch: { title?: string; sheet?: string; active?: boolean }): Promise<string | null> {
    if (!(await this.admin(token))) return "forbidden";
    const clean: { title?: string; sheet?: string; active?: boolean } = {};
    if (typeof patch.title === "string") clean.title = cleanTitle(patch.title);
    if (typeof patch.sheet === "string") {
      if (!patch.sheet.trim()) return "לא נשמר: דף ריק אי אפשר לשמור.";
      if (patch.sheet.length > MAX_SHEET_CHARS) return "לא נשמר: הדף ארוך מדי. אפשר לקצר אותו או לפצל לשני מסמכים.";
      clean.sheet = patch.sheet.trim();
    }
    if (typeof patch.active === "boolean") clean.active = patch.active;
    // Everything switched on is read on every question, so the total is capped.
    const doc = this.store.getDocument(id);
    if (!doc) return "המסמך כבר לא קיים.";
    const willBeActive = clean.active ?? doc.active === 1;
    if (willBeActive && this.store.activeChars(id) + (clean.sheet ?? doc.sheet).length > LIMITS.activeChars) {
      return "לא נשמר: כל המסמכים הפעילים יחד ארוכים מדי. אפשר לכבות מסמך אחר, או לשמור את זה כבוי.";
    }
    return this.store.updateDocument(id, clean, Date.now()) ? null : "המסמך כבר לא קיים.";
  }

  async adminDeleteDocument(token: string, id: number): Promise<boolean> {
    return (await this.admin(token)) && this.store.deleteDocument(id);
  }

  async adminRevoke(token: string, kind: "chat" | "session", id: number): Promise<boolean> {
    if (!(await this.admin(token))) return false;
    if (kind === "session") {
      // The owner cannot sign themselves out from under their own feet by accident.
      if ((await this.session(token))?.id === id) return false;
      return this.store.revokeWebSession(id, Date.now());
    }
    if (id === this.ownerChatId) return false;
    const ok = this.store.revoke(id, Date.now());
    await this.scheduleAlarm();
    return ok;
  }

  // --- reminders: creation ------------------------------------------------

  private listReminders(chatId: number): string {
    const rows = this.store.activeReminders(chatId);
    if (!rows.length) return TEXT.noReminders;
    return rows.map((r) => reminderRow(r, scheduleOf(r))).join("\n\n");
  }

  /** What the model can do. Each handler throws a plain-English Error on bad input, which the model reads. */
  private reminderTools(chatId: number, createdBy: string): { handlers: ToolHandlers; changed: () => boolean; receipts: () => string[] } {
    let changed = false;
    /** One line per reminder really created or cancelled in this turn, for the person to see. */
    const receipts: string[] = [];
    const handlers: ToolHandlers = {
      create_reminder: (input) => {
        const now = Date.now();
        const text = typeof input.text === "string" ? input.text.trim() : "";
        if (!text || text.length > LIMITS.reminderTextChars) {
          throw new Error(`text must be 1-${LIMITS.reminderTextChars} characters.`);
        }
        const kind = input.kind as ScheduleKind;
        if (kind !== "once" && kind !== "daily" && kind !== "weekly") throw new Error("kind must be once, daily or weekly.");
        const time = typeof input.time === "string" ? input.time : "";
        if (!isValidTime(time)) throw new Error("time must be HH:MM in 24-hour form.");
        if (typeof input.needs_ack !== "boolean") throw new Error("needs_ack must be true or false.");

        const schedule: Schedule = { kind, time };
        if (kind === "once") {
          if (typeof input.date !== "string" || !isValidDate(input.date)) throw new Error("date must be a real date as YYYY-MM-DD for a one-off reminder.");
          schedule.date = input.date;
        }
        if (kind === "weekly") {
          const days = Array.isArray(input.weekdays) ? [...new Set(input.weekdays)].sort() : [];
          if (!days.length || !days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) {
            throw new Error("weekdays must list at least one day, 0 (Sunday) to 6 (Saturday), for a weekly reminder.");
          }
          schedule.weekdays = days as number[];
        }

        const nextDue = nextOccurrence(schedule, now, this.tz);
        if (nextDue === null) {
          const local = localParts(now, this.tz);
          throw new Error(`That time has already passed. It is now ${local.date} ${local.time}.`);
        }
        // A retry after a failed turn, or on the next engine, must not leave two reminders for one dose.
        const same = this.store.findSameReminder(chatId, text, schedule);
        if (same !== undefined) throw new Error(`An identical reminder already exists (#${same}); nothing was created.`);
        if (this.store.countActiveReminders(chatId) >= LIMITS.remindersPerChat) {
          throw new Error(`This chat already has ${LIMITS.remindersPerChat} active reminders; cancel one first.`);
        }
        const id = this.store.createReminder({ chatId, text, schedule, needsAck: input.needs_ack, nextDue, createdBy, now });
        changed = true;
        receipts.push(`${TEXT.reminderSaved} ${reminderRow({ id, text: text.replace(/\s+/g, " "), needs_ack: input.needs_ack }, schedule)}`);
        return `Created reminder #${id}: "${text}", ${describeSchedule(schedule)}${input.needs_ack ? ", with confirmation" : ""}. Next send: ${describeInstant(nextDue, this.tz)}.`;
      },
      list_reminders: () => this.listReminders(chatId),
      cancel_reminder: (input) => {
        const id = Number(input.id);
        if (!Number.isInteger(id)) throw new Error("id must be an integer.");
        const row = this.store.activeReminders(chatId).find((r) => r.id === id);
        if (!row || !this.store.cancelReminder(chatId, id)) throw new Error(`No active reminder #${id} in this chat.`);
        changed = true;
        receipts.push(`${TEXT.reminderCancelled} ${reminderRow({ ...row, text: row.text.replace(/\s+/g, " ") }, scheduleOf(row))}`);
        return `Cancelled reminder #${id}.`;
      },
    };
    return { handlers, changed: () => changed, receipts: () => [...receipts] };
  }

  // --- reminders: delivery ------------------------------------------------

  /** One run at a time: the alarm and the cron tick can fire together. */
  private runDue(): Promise<void> {
    this.dueQueue = this.queued(this.dueQueue, () => this.deliverDue(), "deliver");
    return this.dueQueue;
  }

  private async deliverDue(): Promise<void> {
    const now = Date.now();
    const tg = this.tg;

    // Housekeeping does not need to run every minute.
    if (now - Number(this.store.getSetting("purged_at") ?? 0) > HOUR) {
      this.store.purge(now, LIMITS.historyRetention);
      this.store.setSetting("purged_at", String(now));
    }
    if (!tg) return;

    // 1. Turn each due reminder into a delivery and move the reminder on. No awaits: atomic.
    for (const r of this.store.dueReminders(now)) {
      const due = r.next_due!;
      this.store.createDelivery(r, due, now - due > LIMITS.staleAfter);
      this.store.advanceReminder(r.id, nextOccurrence(scheduleOf(r), now, this.tz));
    }

    // 2. Send what is waiting.
    for (const row of this.store.deliveriesByStatus("pending")) {
      // Re-read: a webhook may have cancelled it while an earlier send was in flight.
      const d = this.store.getDelivery(row.id);
      if (!d || d.status !== "pending" || (d.retry_at ?? 0) > Date.now()) continue;
      // However it got this old (an outage, a chat that came back), it goes out as missed, never as current.
      if (!d.missed && now - d.due_at > LIMITS.staleAfter) {
        this.store.markMissed(d.id);
        d.missed = 1;
        d.needs_ack = 0;
      }
      const due = localParts(d.due_at, this.tz);
      const at = due.date === localParts(now, this.tz).date ? due.time : `${due.date.split("-").reverse().join(".")} ${due.time}`;
      const body = d.missed
        ? `⚠️ פספסתי תזכורת שהייתה אמורה לצאת ב‑${at}: ${d.text}`
        : `⏰ ${d.text}${now - d.due_at > LIMITS.lateNoteAfter ? `\n(נשלח באיחור, במקום ב‑${at})` : ""}`;
      await this.send(tg, d, body, (id) => this.store.markSent(d.id, id, Date.now(), d.needs_ack === 1));
    }

    // 3. Chase confirmations that have not arrived.
    for (const row of this.store.deliveriesByStatus("sent")) {
      const d = this.store.getDelivery(row.id);
      if (!d || d.status !== "sent" || (d.retry_at ?? 0) > Date.now()) continue;
      if (Date.now() - (d.last_sent_at ?? 0) < LIMITS.nagInterval) continue;
      if (d.nags_sent >= LIMITS.maxNags) {
        this.store.markExpired(d.id);
        // Not a dead end: a late press still counts, here or on any earlier copy.
        await tg
          .sendMessage(d.chat_id, `⚠️ לא קיבלתי אישור: ${d.text}\n${TEXT.lateAckHint}`, { buttons: [{ text: TEXT.done, callback_data: `ack:${d.id}` }] })
          .then((sent) => this.store.addExpiredCopy(d.id, sent.message_id))
          .catch((err) => log("send_failed", { delivery: d.id, error: String(err) }));
        if (d.chat_id !== this.ownerChatId) await this.notifyOwner(`unconfirmed:${d.id}`, `⚠️ תזכורת לא אושרה אחרי ${LIMITS.maxNags} חזרות: ${d.text}`);
        continue;
      }
      await this.send(tg, d, `⏰ תזכורת חוזרת (${d.nags_sent + 1}/${LIMITS.maxNags}): ${d.text}`, (id) =>
        this.store.markNagged(d.id, id, Date.now()),
      );
    }
  }

  private async send(tg: Telegram, d: DeliveryRow, body: string, onSent: (messageId: number) => void): Promise<void> {
    try {
      const sent = await tg.sendMessage(
        d.chat_id,
        body,
        d.needs_ack ? { buttons: [{ text: TEXT.done, callback_data: `ack:${d.id}` }] } : {},
      );
      onSent(sent.message_id);
    } catch (err) {
      log("send_failed", { delivery: d.id, error: String(err) });
      if (err instanceof TelegramError && err.migrateTo !== undefined) {
        // The group became a supergroup: follow it; the delivery stays pending under the new id.
        this.store.migrateChat(d.chat_id, err.migrateTo, Date.now(), LIMITS.staleAfter);
        this.store.markRetry(d.id, Date.now() + 1000);
        return;
      }
      const now = Date.now();
      // 400/403: the chat is gone or the bot was removed. Otherwise keep trying, more slowly, until it is stale.
      const permanent = err instanceof TelegramError && (err.status === 400 || err.status === 403);
      if (permanent || now - d.due_at > LIMITS.staleAfter) {
        this.store.markFailed(d.id);
        const title = flat(this.store.chatTitle(d.chat_id) ?? "");
        await this.notifyOwner(`delivery_failed:${d.id}`, `⚠️ תזכורת לא נשלחה (${title ? `הקבוצה "${title}", ` : ""}צ'אט ${d.chat_id}): ${d.text}\nאם הבוט הוסר מהקבוצה, צריך לצרף אותו מחדש.`);
        return;
      }
      const wait = err instanceof TelegramError && err.retryAfter ? err.retryAfter * 1000 : Math.min(2 ** d.attempts, 30) * MINUTE;
      this.store.markRetry(d.id, now + Math.max(wait, MINUTE));
    }
  }

  private async scheduleAlarm(): Promise<void> {
    const now = Date.now();
    const candidates = [
      this.tg ? this.store.nextReminderDue() : undefined,
      this.tg ? this.store.nextDeliveryAt(now, LIMITS.nagInterval) : undefined,
      this.store.nextDocumentAt(now),
      this.store.inboxSize() > 0 ? now : undefined,
    ].filter((t): t is number => t !== undefined);
    if (!candidates.length) return void (await this.ctx.storage.deleteAlarm());
    await this.ctx.storage.setAlarm(Math.max(Math.min(...candidates), now + 1000));
  }

  // --- reminders: confirmation --------------------------------------------

  private async onCallback(cq: TgCallbackQuery): Promise<void> {
    const tg = this.tg!;
    const chatId = cq.message?.chat.id;
    const match = /^ack:(\d+)$/.exec(cq.data ?? "");
    if (chatId === undefined || !match || !this.store.isAuthorized(chatId)) {
      await tg.answerCallbackQuery(cq.id).catch(() => undefined);
      return;
    }
    const id = Number(match[1]);
    const now = Date.now();
    const who = displayName(cq.from);
    // Read first, with no await in between: was this one already reported as never confirmed?
    const before = this.store.getDelivery(id);
    const late = before?.status === "expired" && before.nags_sent >= LIMITS.maxNags;
    const acked = this.store.ackDelivery(id, chatId, who, now);
    if (!acked) {
      const existing = this.store.getDelivery(id);
      const note = existing?.chat_id === chatId && existing.status === "acked" ? `כבר סומן על ידי ${existing.acked_by}` : TEXT.ackUnknown;
      await tg.answerCallbackQuery(cq.id, note).catch(() => undefined);
      return;
    }
    await tg.answerCallbackQuery(cq.id, TEXT.ackSaved).catch(() => undefined);
    // Mark every copy (the original and each repeat), so nobody scrolling up sees it as still open.
    const ids = new Set(messageIds(acked));
    if (cq.message) ids.add(cq.message.message_id);
    const done = `✅ ${acked.text}\nבוצע: ${who}, ${localParts(now, this.tz).time}`;
    for (const messageId of ids) {
      await tg.editMessageText(chatId, messageId, done).catch((err) => log("edit_failed", { delivery: id, error: String(err) }));
    }
    // The owner was told it was never confirmed; this is the correction, once.
    if (late && chatId !== this.ownerChatId) {
      await this.notifyOwner(`late_ack:${id}`, `התזכורת שלא אושרה סומנה בסוף כבוצעה: ${acked.text.replace(/\s+/g, " ")}\nסימן "${who}" ב‑${localParts(now, this.tz).time}.`);
    }
    await this.scheduleAlarm();
  }
}

function cleanTitle(raw: string): string {
  return raw.replace(/\.(pdf|txt|md|markdown|csv)$/i, "").replace(/[\u0000-\u001f"<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "מסמך";
}
