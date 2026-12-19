// All persistent state, in the Durable Object's SQLite database.
// Every function here is synchronous, so a group of calls with no `await`
// between them runs atomically.

import type { Schedule, ScheduleKind } from "./time";

// Once the bot is live, a new column needs an ALTER TABLE here: IF NOT EXISTS skips tables that already exist.
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chats (
  chat_id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT,
  authorized_at INTEGER,
  banned_at INTEGER
);
CREATE TABLE IF NOT EXISTS join_attempts (
  chat_id INTEGER NOT NULL,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS processed_updates (
  update_id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS usage (
  chat_id INTEGER NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS usage_at ON usage (at);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS inbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  payload TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  source_name TEXT NOT NULL,
  source_mime TEXT NOT NULL,
  source_bytes INTEGER NOT NULL,
  tg_file_id TEXT,
  status TEXT NOT NULL,
  sheet TEXT NOT NULL DEFAULT '',
  review TEXT,
  error TEXT,
  engine TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS document_chunks (
  doc_id INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (doc_id, seq)
);
CREATE TABLE IF NOT EXISTS web_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_chat ON messages (chat_id, id);
CREATE TABLE IF NOT EXISTS reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  text TEXT NOT NULL,
  kind TEXT NOT NULL,
  time TEXT NOT NULL,
  date TEXT,
  weekdays TEXT,
  needs_ack INTEGER NOT NULL DEFAULT 0,
  next_due INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS reminders_due ON reminders (active, next_due);
CREATE TABLE IF NOT EXISTS deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reminder_id INTEGER NOT NULL,
  chat_id INTEGER NOT NULL,
  text TEXT NOT NULL,
  needs_ack INTEGER NOT NULL,
  due_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER,
  missed INTEGER NOT NULL DEFAULT 0,
  message_ids TEXT NOT NULL DEFAULT '',
  last_sent_at INTEGER,
  nags_sent INTEGER NOT NULL DEFAULT 0,
  acked_by TEXT,
  acked_at INTEGER,
  UNIQUE (reminder_id, due_at)
);
CREATE INDEX IF NOT EXISTS deliveries_status ON deliveries (status);
`;

export interface ReminderRow {
  id: number;
  chat_id: number;
  text: string;
  kind: ScheduleKind;
  time: string;
  date: string | null;
  weekdays: string | null;
  needs_ack: number;
  next_due: number | null;
  active: number;
  created_by: string | null;
}

/**
 * pending → done (no confirmation asked)
 * pending → sent → acked | expired (confirmation asked)
 * pending → failed after repeated send errors
 */
export type DeliveryStatus = "pending" | "sent" | "done" | "acked" | "expired" | "failed";

export interface DeliveryRow {
  id: number;
  reminder_id: number;
  chat_id: number;
  text: string;
  needs_ack: number;
  due_at: number;
  status: DeliveryStatus;
  attempts: number;
  retry_at: number | null;
  /** 1 when the reminder was found too late to be useful and is only reported. */
  missed: number;
  /** Comma-separated ids of every Telegram message sent for this occurrence. */
  message_ids: string;
  last_sent_at: number | null;
  nags_sent: number;
  acked_by: string | null;
  acked_at: number | null;
}

export interface ChatRow {
  chat_id: number;
  kind: string;
  title: string | null;
  authorized_at: number | null;
  banned_at: number | null;
}

/** processing: waiting to be turned into a sheet · ready: answering from it · failed: gave up. */
export type DocumentStatus = "processing" | "ready" | "failed";

export interface DocumentRow {
  id: number;
  title: string;
  source_name: string;
  source_mime: string;
  source_bytes: number;
  tg_file_id: string | null;
  status: DocumentStatus;
  sheet: string;
  /** null: not checked against the source · "": checked, nothing found · otherwise the checker's notes. */
  review: string | null;
  error: string | null;
  engine: string | null;
  active: number;
  attempts: number;
  retry_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface WebSessionRow {
  id: number;
  name: string;
  role: "admin" | "member";
  /** Hash of the code this session signed in with: changing that code signs the session out. */
  code_hash: string;
  created_at: number;
  last_seen: number;
  revoked_at: number | null;
}

export interface HistoryRow {
  role: "user" | "assistant";
  content: string;
}

export function scheduleOf(r: ReminderRow): Schedule {
  return {
    kind: r.kind,
    time: r.time,
    date: r.date,
    weekdays: r.weekdays ? r.weekdays.split(",").map(Number) : null,
  };
}

export class Store {
  constructor(private readonly sql: SqlStorage) {
    // exec() accepts several statements; IF NOT EXISTS makes this safe on every start.
    sql.exec(SCHEMA);
  }

  private all<T>(query: string, ...bindings: unknown[]): T[] {
    return this.sql.exec(query, ...bindings).toArray() as T[];
  }

  private first<T>(query: string, ...bindings: unknown[]): T | undefined {
    return this.all<T>(query, ...bindings)[0];
  }

  // --- settings -----------------------------------------------------------

  getSetting(key: string): string | undefined {
    return this.first<{ value: string }>("SELECT value FROM settings WHERE key = ?", key)?.value;
  }

  setSetting(key: string, value: string): void {
    this.sql.exec("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", key, value);
  }

  // --- updates and chats --------------------------------------------------

  /** True the first time an update id is seen; Telegram re-sends on slow or failed responses. */
  claimUpdate(updateId: number, now: number): boolean {
    const before = this.first<{ n: number }>("SELECT COUNT(*) AS n FROM processed_updates WHERE update_id = ?", updateId)?.n ?? 0;
    if (before > 0) return false;
    this.sql.exec("INSERT INTO processed_updates (update_id, at) VALUES (?, ?)", updateId, now);
    return true;
  }

  isAuthorized(chatId: number): boolean {
    return this.first<{ a: number | null }>("SELECT authorized_at AS a FROM chats WHERE chat_id = ?", chatId)?.a != null;
  }

  /** True the first time a chat is seen at all; used to answer a stranger's /start only once. */
  firstContact(chatId: number, kind: string): boolean {
    if (this.first("SELECT 1 AS x FROM chats WHERE chat_id = ?", chatId)) return false;
    this.sql.exec("INSERT INTO chats (chat_id, kind) VALUES (?, ?)", chatId, kind);
    return true;
  }

  authorize(chatId: number, kind: string, title: string | null, now: number): void {
    this.sql.exec(
      "INSERT INTO chats (chat_id, kind, title, authorized_at) VALUES (?, ?, ?, ?) ON CONFLICT (chat_id) DO UPDATE SET authorized_at = excluded.authorized_at, title = excluded.title, kind = excluded.kind",
      chatId, kind, title, now,
    );
  }

  isBanned(chatId: number): boolean {
    return this.first<{ b: number | null }>("SELECT banned_at AS b FROM chats WHERE chat_id = ?", chatId)?.b != null;
  }

  /** Lets a revoked chat join again with the code. */
  unban(chatId: number): boolean {
    return this.first("UPDATE chats SET banned_at = NULL WHERE chat_id = ? AND banned_at IS NOT NULL RETURNING chat_id", chatId) !== undefined;
  }

  /** Cuts a chat off, stops everything scheduled for it, and keeps it from rejoining with the code. */
  revoke(chatId: number, now: number): boolean {
    const row = this.first("UPDATE chats SET authorized_at = NULL, banned_at = ? WHERE chat_id = ? AND authorized_at IS NOT NULL RETURNING chat_id", now, chatId);
    if (!row) return false;
    this.sql.exec("UPDATE reminders SET active = 0 WHERE chat_id = ?", chatId);
    this.sql.exec("UPDATE deliveries SET status = 'expired' WHERE chat_id = ? AND status IN ('pending', 'sent')", chatId);
    this.sql.exec("DELETE FROM messages WHERE chat_id = ?", chatId);
    this.sql.exec("DELETE FROM settings WHERE key = ?", `group_always:${chatId}`);
    return true;
  }

  /** The name a group had when it joined, if any. */
  chatTitle(chatId: number): string | null {
    return this.first<{ title: string | null }>("SELECT title FROM chats WHERE chat_id = ?", chatId)?.title ?? null;
  }

  authorizedChats(): ChatRow[] {
    return this.all<ChatRow>("SELECT * FROM chats WHERE authorized_at IS NOT NULL ORDER BY authorized_at ASC");
  }

  /** Telegram gives a group a new id when it becomes a supergroup; carry everything over. */
  migrateChat(from: number, to: number, now: number, staleMs: number): void {
    const old = this.first<ChatRow>("SELECT * FROM chats WHERE chat_id = ?", from);
    if (!old) return;
    const existing = this.first<ChatRow>("SELECT * FROM chats WHERE chat_id = ?", to);
    // If the new id is already known, merge: never take away access it has, never drop a ban.
    this.sql.exec("DELETE FROM chats WHERE chat_id IN (?, ?)", from, to);
    this.sql.exec(
      "INSERT INTO chats (chat_id, kind, title, authorized_at, banned_at) VALUES (?, 'supergroup', ?, ?, ?)",
      to, existing?.title ?? old.title, existing?.authorized_at ?? old.authorized_at, existing?.banned_at ?? old.banned_at,
    );
    // A ban on either side wins over access on the other.
    this.sql.exec("UPDATE chats SET authorized_at = NULL WHERE chat_id = ? AND banned_at IS NOT NULL", to);
    this.sql.exec("UPDATE messages SET chat_id = ? WHERE chat_id = ?", to, from);
    // The group's "answer every message" switch follows it to the new id.
    this.sql.exec("UPDATE OR REPLACE settings SET key = ? WHERE key = ?", `group_always:${to}`, `group_always:${from}`);
    this.sql.exec("UPDATE reminders SET chat_id = ? WHERE chat_id = ?", to, from);
    this.sql.exec("UPDATE deliveries SET chat_id = ? WHERE chat_id = ?", to, from);
    this.sql.exec("UPDATE usage SET chat_id = ? WHERE chat_id = ?", to, from);
    // Recent sends that failed against the old id get another chance; old ones stay failed.
    this.sql.exec(
      "UPDATE deliveries SET status = 'pending', retry_at = NULL WHERE chat_id = ? AND status = 'failed' AND due_at > ?",
      to, now - staleMs,
    );
  }

  /** False once this chat or address has failed too often in the last hour. Successful joins are not counted. */
  mayTryJoin(chatId: number, now: number, perHour: number): boolean {
    const failed = this.first<{ n: number }>("SELECT COUNT(*) AS n FROM join_attempts WHERE chat_id = ? AND at > ?", chatId, now - 3600_000)?.n ?? 0;
    return failed < perHour;
  }

  recordJoinFailure(chatId: number, now: number): void {
    this.sql.exec("INSERT INTO join_attempts (chat_id, at) VALUES (?, ?)", chatId, now);
  }

  joinAttemptsSince(since: number): number {
    return this.first<{ n: number }>("SELECT COUNT(*) AS n FROM join_attempts WHERE at > ?", since)?.n ?? 0;
  }

  // --- model usage (kept apart from history so /forget cannot reset the limits) ---

  recordUsage(chatId: number, now: number): void {
    this.sql.exec("INSERT INTO usage (chat_id, at) VALUES (?, ?)", chatId, now);
  }

  usageSince(since: number, chatId?: number): number {
    return chatId === undefined
      ? this.first<{ n: number }>("SELECT COUNT(*) AS n FROM usage WHERE at > ?", since)?.n ?? 0
      : this.first<{ n: number }>("SELECT COUNT(*) AS n FROM usage WHERE chat_id = ? AND at > ?", chatId, since)?.n ?? 0;
  }

  // --- conversation history ----------------------------------------------

  addMessage(chatId: number, role: "user" | "assistant", content: string, now: number): void {
    this.sql.exec("INSERT INTO messages (chat_id, role, content, at) VALUES (?, ?, ?, ?)", chatId, role, content, now);
  }

  recentMessages(chatId: number, limit: number, since: number): HistoryRow[] {
    return this.all<HistoryRow>(
      "SELECT role, content FROM (SELECT id, role, content FROM messages WHERE chat_id = ? AND at > ? ORDER BY id DESC LIMIT ?) ORDER BY id ASC",
      chatId, since, limit,
    );
  }

  clearHistory(chatId: number): void {
    this.sql.exec("DELETE FROM messages WHERE chat_id = ?", chatId);
  }

  // --- reminders ----------------------------------------------------------

  createReminder(r: {
    chatId: number; text: string; schedule: Schedule; needsAck: boolean; nextDue: number; createdBy: string; now: number;
  }): number {
    const row = this.first<{ id: number }>(
      "INSERT INTO reminders (chat_id, text, kind, time, date, weekdays, needs_ack, next_due, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
      r.chatId, r.text, r.schedule.kind, r.schedule.time, r.schedule.date ?? null,
      r.schedule.weekdays?.length ? r.schedule.weekdays.join(",") : null,
      r.needsAck ? 1 : 0, r.nextDue, r.createdBy, r.now,
    );
    return row!.id;
  }

  /** An active reminder with the same wording and schedule, if one exists. */
  findSameReminder(chatId: number, text: string, s: Schedule): number | undefined {
    return this.first<{ id: number }>(
      "SELECT id FROM reminders WHERE chat_id = ? AND active = 1 AND text = ? AND kind = ? AND time = ? AND IFNULL(date, '') = ? AND IFNULL(weekdays, '') = ?",
      chatId, text, s.kind, s.time, s.date ?? "", s.weekdays?.length ? s.weekdays.join(",") : "",
    )?.id;
  }

  activeReminders(chatId: number): ReminderRow[] {
    return this.all<ReminderRow>("SELECT * FROM reminders WHERE chat_id = ? AND active = 1 ORDER BY next_due ASC", chatId);
  }

  countActiveReminders(chatId: number): number {
    return this.first<{ n: number }>("SELECT COUNT(*) AS n FROM reminders WHERE chat_id = ? AND active = 1", chatId)?.n ?? 0;
  }

  cancelReminder(chatId: number, id: number): boolean {
    const row = this.first<{ id: number }>("UPDATE reminders SET active = 0 WHERE id = ? AND chat_id = ? AND active = 1 RETURNING id", id, chatId);
    if (!row) return false;
    // Stop chasing confirmations for occurrences of a reminder that no longer exists.
    this.sql.exec("UPDATE deliveries SET status = 'expired' WHERE reminder_id = ? AND status IN ('pending', 'sent')", id);
    return true;
  }

  dueReminders(now: number): ReminderRow[] {
    return this.all<ReminderRow>("SELECT * FROM reminders WHERE active = 1 AND next_due IS NOT NULL AND next_due <= ? ORDER BY next_due ASC", now);
  }

  /** Moves a reminder to its next occurrence, or retires it when there is none. */
  advanceReminder(id: number, nextDue: number | null): void {
    if (nextDue === null) this.sql.exec("UPDATE reminders SET active = 0, next_due = NULL WHERE id = ?", id);
    else this.sql.exec("UPDATE reminders SET next_due = ? WHERE id = ?", nextDue, id);
  }

  nextReminderDue(): number | undefined {
    return this.first<{ t: number | null }>("SELECT MIN(next_due) AS t FROM reminders WHERE active = 1")?.t ?? undefined;
  }

  // --- deliveries ---------------------------------------------------------

  /** One row per occurrence; the UNIQUE key makes a repeated tick a no-op. */
  createDelivery(r: ReminderRow, dueAt: number, missed = false): void {
    this.sql.exec(
      "INSERT OR IGNORE INTO deliveries (reminder_id, chat_id, text, needs_ack, due_at, missed) VALUES (?, ?, ?, ?, ?, ?)",
      r.id, r.chat_id, r.text, missed ? 0 : r.needs_ack, dueAt, missed ? 1 : 0,
    );
  }

  deliveriesByStatus(status: DeliveryStatus): DeliveryRow[] {
    return this.all<DeliveryRow>("SELECT * FROM deliveries WHERE status = ? ORDER BY due_at ASC", status);
  }

  getDelivery(id: number): DeliveryRow | undefined {
    return this.first<DeliveryRow>("SELECT * FROM deliveries WHERE id = ?", id);
  }

  // Each transition names the status it expects, so a row that changed while a
  // send was in flight (confirmed, cancelled) is left as it is.

  markSent(id: number, messageId: number, now: number, needsAck: boolean): void {
    this.sql.exec(
      "UPDATE deliveries SET status = ?, message_ids = ?, last_sent_at = ?, retry_at = NULL, attempts = 0 WHERE id = ? AND status = 'pending'",
      needsAck ? "sent" : "done", String(messageId), now, id,
    );
  }

  markNagged(id: number, messageId: number, now: number): void {
    this.sql.exec(
      "UPDATE deliveries SET nags_sent = nags_sent + 1, message_ids = message_ids || ',' || ?, last_sent_at = ?, retry_at = NULL, attempts = 0 WHERE id = ? AND status = 'sent'",
      String(messageId), now, id,
    );
  }

  /** A send failed for now: try again at `retryAt`. */
  markRetry(id: number, retryAt: number): void {
    this.sql.exec("UPDATE deliveries SET attempts = attempts + 1, retry_at = ? WHERE id = ? AND status IN ('pending', 'sent')", retryAt, id);
  }

  /** Too late to be useful: it will go out as a "missed" notice with no Done button. */
  markMissed(id: number): void {
    this.sql.exec("UPDATE deliveries SET missed = 1, needs_ack = 0 WHERE id = ? AND status = 'pending'", id);
  }

  markFailed(id: number): void {
    this.sql.exec("UPDATE deliveries SET status = 'failed' WHERE id = ? AND status IN ('pending', 'sent')", id);
  }

  markExpired(id: number): void {
    this.sql.exec("UPDATE deliveries SET status = 'expired' WHERE id = ? AND status = 'sent'", id);
  }

  /** The "never confirmed" notice is one more copy to mark when someone confirms late. */
  addExpiredCopy(id: number, messageId: number): void {
    this.sql.exec("UPDATE deliveries SET message_ids = message_ids || ',' || ? WHERE id = ? AND status = 'expired'", String(messageId), id);
  }

  /** Returns the row only if this call is the one that confirmed it. */
  ackDelivery(id: number, chatId: number, by: string, now: number): DeliveryRow | undefined {
    return this.first<DeliveryRow>(
      "UPDATE deliveries SET status = 'acked', acked_by = ?, acked_at = ? WHERE id = ? AND chat_id = ? AND status IN ('sent', 'expired') RETURNING *",
      by, now, id, chatId,
    );
  }

  /** When the delivery pass next has something to do, or undefined when it has nothing. */
  nextDeliveryAt(now: number, nagIntervalMs: number): number | undefined {
    const pending = this.first<{ t: number | null }>("SELECT MIN(IFNULL(retry_at, ?)) AS t FROM deliveries WHERE status = 'pending'", now)?.t;
    const nag = this.first<{ t: number | null }>(
      "SELECT MIN(MAX(last_sent_at + ?, IFNULL(retry_at, 0))) AS t FROM deliveries WHERE status = 'sent'", nagIntervalMs,
    )?.t;
    const times = [pending, nag].filter((t): t is number => t != null);
    return times.length ? Math.min(...times) : undefined;
  }

  // --- questions waiting for an answer ------------------------------------

  pushInbox(chatId: number, payload: unknown, now: number): void {
    this.sql.exec("INSERT INTO inbox (chat_id, payload, at) VALUES (?, ?, ?)", chatId, JSON.stringify(payload), now);
  }

  inboxPending(chatId: number): number {
    return this.first<{ n: number }>("SELECT COUNT(*) AS n FROM inbox WHERE chat_id = ?", chatId)?.n ?? 0;
  }

  /** Removes and returns the oldest waiting question: each is attempted once, then answered or apologised for. */
  takeInbox<T>(): T | undefined {
    const row = this.first<{ id: number; payload: string }>("SELECT id, payload FROM inbox ORDER BY id ASC LIMIT 1");
    if (!row) return undefined;
    this.sql.exec("DELETE FROM inbox WHERE id = ?", row.id);
    return JSON.parse(row.payload) as T;
  }

  inboxSize(): number {
    return this.first<{ n: number }>("SELECT COUNT(*) AS n FROM inbox")?.n ?? 0;
  }

  // --- documents ----------------------------------------------------------

  private touchDocs(): void {
    this.setSetting("docs_version", String(Number(this.getSetting("docs_version") ?? 0) + 1));
    this.setSetting("docs_changed_at", String(Date.now()));
  }

  createDocument(d: { title: string; name: string; mime: string; bytes: number; tgFileId?: string; now: number }): number {
    return this.first<{ id: number }>(
      "INSERT INTO documents (title, source_name, source_mime, source_bytes, tg_file_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'processing', ?, ?) RETURNING id",
      d.title, d.name, d.mime, d.bytes, d.tgFileId ?? null, d.now, d.now,
    )!.id;
  }

  /** A row holds at most about 2 MB, so an upload is stored in slices. */
  addChunk(docId: number, seq: number, data: ArrayBuffer): void {
    this.sql.exec("INSERT INTO document_chunks (doc_id, seq, data) VALUES (?, ?, ?)", docId, seq, data);
  }

  readChunks(docId: number): ArrayBuffer[] {
    return this.all<{ data: ArrayBuffer }>("SELECT data FROM document_chunks WHERE doc_id = ? ORDER BY seq ASC", docId).map((r) => r.data);
  }

  dropChunks(docId: number): void {
    this.sql.exec("DELETE FROM document_chunks WHERE doc_id = ?", docId);
  }

  getDocument(id: number): DocumentRow | undefined {
    return this.first<DocumentRow>("SELECT * FROM documents WHERE id = ?", id);
  }

  documents(): DocumentRow[] {
    return this.all<DocumentRow>("SELECT * FROM documents ORDER BY id ASC");
  }

  /** Characters the model would read on every question, optionally leaving one document out. */
  activeChars(exceptId = 0): number {
    return this.first<{ n: number | null }>("SELECT SUM(LENGTH(sheet)) AS n FROM documents WHERE status = 'ready' AND active = 1 AND id != ?", exceptId)?.n ?? 0;
  }

  /** What the model reads: ready, switched-on documents. */
  activeSheets(): { title: string; text: string; updatedAt: number }[] {
    return this.all<{ title: string; text: string; updatedAt: number }>(
      "SELECT title, sheet AS text, updated_at AS updatedAt FROM documents WHERE status = 'ready' AND active = 1 ORDER BY id ASC",
    );
  }

  /** When what the bot answers from last changed (an edit, a switch, a deletion). 0 before the first change. */
  docsChangedAt(): number {
    return Number(this.getSetting("docs_changed_at") ?? 0);
  }

  docsVersion(): string {
    return this.getSetting("docs_version") ?? "0";
  }

  documentsToProcess(now: number): DocumentRow[] {
    return this.all<DocumentRow>("SELECT * FROM documents WHERE status = 'processing' AND IFNULL(retry_at, 0) <= ? ORDER BY id ASC", now);
  }

  nextDocumentAt(now: number): number | undefined {
    return this.first<{ t: number | null }>("SELECT MIN(IFNULL(retry_at, ?)) AS t FROM documents WHERE status = 'processing'", now)?.t ?? undefined;
  }

  documentReady(id: number, sheet: string, review: string | null, engine: string | null, active: boolean, now: number): void {
    this.sql.exec(
      "UPDATE documents SET status = 'ready', sheet = ?, review = ?, engine = ?, active = ?, error = NULL, retry_at = NULL, updated_at = ? WHERE id = ?",
      sheet, review, engine, active ? 1 : 0, now, id,
    );
    this.dropChunks(id);
    this.touchDocs();
  }

  documentRetry(id: number, retryAt: number, error: string): void {
    this.sql.exec("UPDATE documents SET attempts = attempts + 1, retry_at = ?, error = ? WHERE id = ?", retryAt, error, id);
  }

  documentFailed(id: number, error: string, now: number): void {
    this.sql.exec("UPDATE documents SET status = 'failed', error = ?, updated_at = ? WHERE id = ?", error, now, id);
    this.dropChunks(id);
  }

  /** The owner's own edits: the title, the sheet text, or whether the bot uses it. An edited sheet is the owner's word, so the checker's notes are cleared. */
  updateDocument(id: number, patch: { title?: string; sheet?: string; active?: boolean }, now: number): boolean {
    const doc = this.getDocument(id);
    if (!doc) return false;
    this.sql.exec(
      "UPDATE documents SET title = ?, sheet = ?, active = ?, review = ?, updated_at = ? WHERE id = ?",
      patch.title ?? doc.title,
      patch.sheet ?? doc.sheet,
      patch.active === undefined ? doc.active : patch.active ? 1 : 0,
      patch.sheet !== undefined && patch.sheet !== doc.sheet ? "" : doc.review,
      now, id,
    );
    this.touchDocs();
    return true;
  }

  deleteDocument(id: number): boolean {
    const row = this.first("DELETE FROM documents WHERE id = ? RETURNING id", id);
    this.dropChunks(id);
    if (row) this.touchDocs();
    return row !== undefined;
  }

  // --- browser sessions ---------------------------------------------------

  createWebSession(tokenHash: string, name: string, role: "admin" | "member", codeHash: string, now: number): number {
    return this.first<{ id: number }>(
      "INSERT INTO web_sessions (token_hash, name, role, code_hash, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
      tokenHash, name, role, codeHash, now, now,
    )!.id;
  }

  webSession(tokenHash: string, now: number): WebSessionRow | undefined {
    const row = this.first<WebSessionRow>("SELECT id, name, role, code_hash, created_at, last_seen, revoked_at FROM web_sessions WHERE token_hash = ? AND revoked_at IS NULL", tokenHash);
    if (row && now - row.last_seen > 3600_000) this.sql.exec("UPDATE web_sessions SET last_seen = ? WHERE id = ?", now, row.id);
    return row;
  }

  webSessions(): WebSessionRow[] {
    return this.all<WebSessionRow>("SELECT id, name, role, code_hash, created_at, last_seen, revoked_at FROM web_sessions WHERE revoked_at IS NULL ORDER BY id ASC");
  }

  revokeWebSession(id: number, now: number): boolean {
    return this.first("UPDATE web_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL RETURNING id", now, id) !== undefined;
  }

  /** Sessions opened with a code that has since been changed are dead; stop counting them. */
  revokeStaleWebSessions(role: "admin" | "member", currentCodeHash: string, now: number): void {
    this.sql.exec("UPDATE web_sessions SET revoked_at = ? WHERE role = ? AND revoked_at IS NULL AND code_hash != ?", now, role, currentCodeHash);
  }

  /** Signs out the sessions of a role that were used longest ago, keeping the newest `keep`. */
  trimWebSessions(role: "admin" | "member", keep: number, now: number): void {
    this.sql.exec(
      "UPDATE web_sessions SET revoked_at = ? WHERE revoked_at IS NULL AND role = ? AND id NOT IN (SELECT id FROM web_sessions WHERE revoked_at IS NULL AND role = ? ORDER BY last_seen DESC, id DESC LIMIT ?)",
      now, role, role, keep,
    );
  }

  revokeWebSessionByToken(tokenHash: string, now: number): void {
    this.sql.exec("UPDATE web_sessions SET revoked_at = ? WHERE token_hash = ?", now, tokenHash);
  }

  // --- things the owner should know about ---------------------------------

  addEvent(text: string, now: number): void {
    this.sql.exec("INSERT INTO events (text, at) VALUES (?, ?)", text, now);
    this.sql.exec("DELETE FROM events WHERE id <= (SELECT MAX(id) FROM events) - 50");
  }

  recentEvents(limit: number): { text: string; at: number }[] {
    return this.all<{ text: string; at: number }>("SELECT text, at FROM events ORDER BY id DESC LIMIT ?", limit);
  }

  // --- housekeeping -------------------------------------------------------

  purge(now: number, historyMs: number): void {
    this.sql.exec("DELETE FROM messages WHERE at < ?", now - historyMs);
    this.sql.exec("DELETE FROM processed_updates WHERE at < ?", now - 2 * 86_400_000);
    this.sql.exec("DELETE FROM join_attempts WHERE at < ?", now - 86_400_000);
    this.sql.exec("DELETE FROM usage WHERE at < ?", now - 2 * 86_400_000);
    this.sql.exec("DELETE FROM settings WHERE key LIKE 'notified:%' AND CAST(value AS INTEGER) < ?", now - 86_400_000);
    this.sql.exec("DELETE FROM web_sessions WHERE revoked_at IS NOT NULL AND revoked_at < ?", now - 30 * 86_400_000);
    // Browser sessions unused for three months are signed out.
    this.sql.exec("UPDATE web_sessions SET revoked_at = ? WHERE revoked_at IS NULL AND last_seen < ?", now, now - 90 * 86_400_000);
    // Strangers who only ever said /start are remembered so they are answered once; forget them only if they pile up.
    const strangers = this.first<{ n: number }>("SELECT COUNT(*) AS n FROM chats WHERE authorized_at IS NULL AND banned_at IS NULL")?.n ?? 0;
    if (strangers > 2000) this.sql.exec("DELETE FROM chats WHERE authorized_at IS NULL AND banned_at IS NULL");
    this.sql.exec("DELETE FROM deliveries WHERE status IN ('done', 'acked', 'expired', 'failed') AND due_at < ?", now - 30 * 86_400_000);
  }
}
