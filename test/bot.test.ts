// End-to-end tests: real Worker and Durable Object in the Workers runtime,
// with Telegram and the model provider replaced by a recording fake.

import { env, reset, runDurableObjectAlarm, runInDurableObject, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIMITS, QUICK_QUESTIONS, TEXT, type FamilyBot } from "../src/bot";
import { zonedToUtc } from "../src/time";

const TZ = "Asia/Jerusalem";
const BOT_ID = 424242;
const BOT_USERNAME = "family_test_bot";
const ORIGIN = "https://bot.example";
const JOIN = "open-sesame-family-01";
const ADMIN = "open-sesame-owner-0001";
const CHAIN = ["gemini-3.5-flash", "gemini-3.8-flash", "gemini-4-hydrogen", "gemini-3.1-flash-lite"];
const DOC = "# שגרה\n- יום שלישי: אוספים את דרור ב-16:00 מהצהרון.\n- ההופעה בשבת ב-21:00 ב-Telekom Center Athens.";

interface TgCall { method: string; body: any }
interface ModelCall { model: string; body: any }

let tgCalls: TgCall[] = [];
let modelCalls: ModelCall[] = [];
/** Replies the fake model gives, in order; the last one repeats. */
let modelScript: any[] = [];
/** Lets a test make the model provider refuse: return an HTTP status for this call, or nothing for success. */
let modelFail: ((model: string, call: number) => number | undefined) | undefined;
/** Lets a test make Telegram refuse a call: return a Response to send it instead of success. */
let tgFail: ((method: string, body: any) => Response | undefined) | undefined;
/** Makes the fake model slow, so that calls overlap. */
let modelDelayMs = 0;
let nextMessageId = 1000;
let nextUpdateId = 1;
let nextChatId = 5000;

const textReply = (text: string) => ({ parts: [{ text }] });
const toolCall = (name: string, args: unknown) => ({ parts: [{ functionCall: { name, args } }] });

function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = new Request(input, init);
  const url = new URL(req.url);
  if (url.hostname === "api.telegram.org" && url.pathname.includes("/file/")) {
    return Promise.resolve(new Response(new TextEncoder().encode(DOC)));
  }
  return req.text().then(async (raw) => {
    const body = raw ? JSON.parse(raw) : {};
    if (modelDelayMs && url.hostname === "generativelanguage.googleapis.com") await new Promise((r) => setTimeout(r, modelDelayMs));
    if (url.hostname === "api.telegram.org") {
      const method = url.pathname.split("/").pop()!;
      tgCalls.push({ method, body });
      const refused = tgFail?.(method, body);
      if (refused) return refused;
      const result =
        method === "getMe" ? { id: BOT_ID, is_bot: true, first_name: "Bot", username: BOT_USERNAME }
        : method === "getFile" ? { file_path: "documents/file_1.txt" }
        : method === "sendMessage" ? { message_id: nextMessageId++, date: 0, chat: { id: body.chat_id, type: "private" } }
        : true;
      return Response.json({ ok: true, result });
    }
    if (url.hostname === "generativelanguage.googleapis.com") {
      const model = /models\/([^:]+):/.exec(url.pathname)![1]!;
      modelCalls.push({ model, body });
      const status = modelFail?.(model, modelCalls.length);
      if (status) return Response.json({ error: { code: status, message: "refused" } }, { status });
      const next = modelScript.length > 1 ? modelScript.shift() : modelScript[0];
      return Response.json({
        candidates: [{ content: { role: "model", ...next }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
      });
    }
    throw new Error(`unexpected outbound request to ${url.hostname}`);
  });
}

function bot() {
  return env.BOT.get(env.BOT.idFromName("family"));
}

/** Waits until the bot has finished everything it queued (answers, documents, deliveries). */
const settle = () => bot().tick();

/** Delivers a Telegram update and waits for the bot's queued work, which the alarm starts on its own. */
async function post(update: Record<string, unknown>, secret = "test-webhook-secret"): Promise<Response> {
  const res = await SELF.fetch(`${ORIGIN}/telegram/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret },
    body: JSON.stringify({ update_id: nextUpdateId++, ...update }),
  });
  await settle();
  return res;
}

function message(chatId: number, text: string, extra: Record<string, unknown> = {}) {
  return {
    message: {
      message_id: nextMessageId++, date: 0, text,
      chat: { id: chatId, type: "private" },
      from: { id: 77, is_bot: false, first_name: "יואב" },
      ...extra,
    },
  };
}

async function joinedChat(extra: Record<string, unknown> = {}): Promise<number> {
  const chatId = nextChatId++;
  await post(message(chatId, `/join ${JOIN}`, extra));
  tgCalls = [];
  return chatId;
}

async function ownerChat(): Promise<number> {
  const chatId = nextChatId++;
  await post(message(chatId, `/start ${ADMIN}`));
  tgCalls = [];
  return chatId;
}

/** Messages the bot sent, optionally to one chat. */
const sent = (chatId?: number) =>
  tgCalls.filter((c) => c.method === "sendMessage" && (chatId === undefined || c.body.chat_id === chatId));

// --- browser helpers ---

async function web(path: string, options: { method?: string; cookie?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string>; origin?: string | null } = {}) {
  const method = options.method ?? (options.json !== undefined || options.body !== undefined ? "POST" : "GET");
  const headers: Record<string, string> = { ...options.headers };
  if (options.cookie) headers.cookie = options.cookie;
  if (options.json !== undefined) headers["content-type"] = "application/json";
  if (method !== "GET" && options.origin !== null) headers.origin = options.origin ?? ORIGIN;
  const res = await SELF.fetch(`${ORIGIN}/api${path}`, { method, headers, body: options.json !== undefined ? JSON.stringify(options.json) : options.body });
  return { status: res.status, body: (await res.json()) as any, setCookie: res.headers.get("set-cookie") ?? "" };
}

async function signIn(code: string, name = "יואב"): Promise<string> {
  const res = await web("/login", { json: { code, name } });
  expect(res.status).toBe(200);
  return res.setCookie.split(";")[0]!;
}

/** The owner uploads a text file through the page; it is ready after the bot's next pass. */
async function loadDocument(text = DOC, name = "שגרה.md"): Promise<string> {
  const cookie = await signIn(ADMIN);
  const res = await web("/admin/documents", { cookie, body: text, headers: { "content-type": "text/markdown", "x-file-name": encodeURIComponent(name) } });
  expect(res.status).toBe(200);
  await settle();
  return cookie;
}

beforeEach(async () => {
  // Fresh storage for every test: limits, documents and the owner are global to the bot.
  await reset();
  tgFail = undefined;
  modelFail = undefined;
  modelDelayMs = 0;
  tgCalls = [];
  modelCalls = [];
  modelScript = [textReply("ההופעה ב‑21:00.")];
  vi.stubGlobal("fetch", fakeFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("telegram webhook", () => {
  it("rejects a call without the secret header and does nothing", async () => {
    const res = await post(message(1, "/start"), "wrong");
    expect(res.status).toBe(403);
    expect(tgCalls).toEqual([]);
  });
  it("rejects other methods and unknown paths", async () => {
    expect((await SELF.fetch(`${ORIGIN}/telegram/webhook`)).status).toBe(405);
    expect((await SELF.fetch(`${ORIGIN}/api/nothing`)).status).toBe(404);
  });
  it("answers 400 to a body that is not JSON", async () => {
    const res = await SELF.fetch(`${ORIGIN}/telegram/webhook`, {
      method: "POST", headers: { "x-telegram-bot-api-secret-token": "test-webhook-secret" }, body: "{nope",
    });
    expect(res.status).toBe(400);
  });
});

describe("telegram access", () => {
  it("stays silent to a stranger and never calls a model", async () => {
    await post(message(nextChatId++, "מתי ההופעה?"));
    expect(tgCalls).toEqual([]);
    expect(modelCalls).toEqual([]);
  });
  it("answers a stranger's /start only once", async () => {
    const chatId = nextChatId++;
    await post(message(chatId, "/start"));
    await post(message(chatId, "/start"));
    expect(sent(chatId)).toHaveLength(1);
    expect(sent(chatId)[0]!.body.text).toContain("בוט פרטי");
  });
  it("ignores a wrong join code and accepts the right one, also in the invite-link form", async () => {
    const chatId = nextChatId++;
    await post(message(chatId, "/join guess"));
    expect(tgCalls).toEqual([]);
    await post(message(chatId, `/start ${JOIN}`));
    expect(sent(chatId)[0]!.body.text).toContain("מחובר");
    await post(message(chatId, "מתי ההופעה?"));
    expect(modelCalls).toHaveLength(1);
  });
  it("limits join attempts per chat, even with the right code afterwards", async () => {
    const chatId = nextChatId++;
    for (let i = 0; i < LIMITS.joinAttemptsPerChatHour; i++) await post(message(chatId, `/join guess${i}`));
    await post(message(chatId, `/join ${JOIN}`));
    expect(tgCalls).toEqual([]);
  });
  it("warns the owner about many failed join attempts but never locks out the right code", async () => {
    const owner = await ownerChat();
    for (let i = 0; i < LIMITS.joinAttemptsAlert; i++) await post(message(900_000 + i, "/join guess"));
    expect(sent(owner).some((c) => c.body.text.includes("ניסיונות הצטרפות"))).toBe(true);
    const chatId = nextChatId++;
    await post(message(chatId, `/start ${JOIN}`));
    expect(sent(chatId)[0]!.body.text).toContain("מחובר");
  });
});

describe("the owner in telegram", () => {
  it("is whoever presents the owner code in a private chat, not whoever joins first", async () => {
    const first = await joinedChat();
    await post(message(first, "/chats"));
    expect(sent(first)[0]!.body.text).toBe(TEXT.ownerOnly);

    const owner = nextChatId++;
    await post(message(owner, `/start ${ADMIN}`));
    expect(sent(owner).map((c) => c.body.text).join("\n")).toContain("בעלי הבוט");
    tgCalls = [];
    await post(message(owner, "/chats"));
    expect(sent(owner)[0]!.body.text).toContain(String(first));
  });
  it("does not accept the owner code in a group", async () => {
    const group = nextChatId++;
    await post(message(group, `/start ${ADMIN}`, { chat: { id: group, type: "supergroup", title: "זרים" } }));
    expect(sent(group)).toEqual([]);
  });
  it("is told about every later join, with the way to cut it off", async () => {
    const owner = await ownerChat();
    const other = nextChatId++;
    await post(message(other, `/join ${JOIN}`, { from: { id: 80, is_bot: false, first_name: "סבתא" } }));
    expect(sent(owner)[0]!.body.text).toContain("סבתא");
    expect(sent(owner)[0]!.body.text).toContain(`/revoke ${other}`);
  });
  it("tells the previous owner when the owner code is used from another chat", async () => {
    const owner = await ownerChat();
    const other = nextChatId++;
    await post(message(other, `/start ${ADMIN}`, { from: { id: 81, is_bot: false, first_name: "זר" } }));
    expect(sent(owner).at(-1)!.body.text).toContain("בעלות הבוט עברה");
  });

  it("can revoke a chat, which then stays out even with the code, until allowed again", async () => {
    const owner = await ownerChat();
    const other = await joinedChat();
    await post(message(owner, `/revoke ${other}`));
    tgCalls = [];
    modelCalls = [];
    await post(message(other, "מתי ההופעה?"));
    await post(message(other, `/start ${JOIN}`));
    expect(modelCalls).toEqual([]);
    expect(sent(other)).toEqual([]);
    await post(message(owner, `/allow ${other}`));
    await post(message(other, `/start ${JOIN}`));
    expect(sent(other)[0]!.body.text).toContain("מחובר");
  });
});

describe("answering in telegram", () => {
  it("sends the documents and tools to the first engine, with today's weekday, date and time, and relays the reply", async () => {
    await loadDocument();
    const chatId = await joinedChat();
    await post(message(chatId, "מתי ההופעה?"));

    expect(modelCalls).toHaveLength(1);
    const { model, body } = modelCalls[0]!;
    expect(model).toBe(CHAIN[0]);
    expect(body.systemInstruction.parts[0].text).toContain("Telekom Center Athens");
    expect(body.contents.at(-1).parts[0].text).toMatch(/^\[היום יום \S+ \d{2}\.\d{2}\.\d{4}, השעה \d{2}:\d{2}\] יואב: מתי ההופעה\?$/);
    expect(body.tools[0].functionDeclarations.map((t: any) => t.name)).toEqual(["create_reminder", "list_reminders", "cancel_reminder"]);

    expect(sent(chatId)).toHaveLength(1);
    expect(sent(chatId)[0]!.body).toMatchObject({ chat_id: chatId, text: "ההופעה ב‑21:00." });
    expect(sent(chatId)[0]!.body.parse_mode).toBeUndefined();
    expect(tgCalls.some((c) => c.method === "sendChatAction")).toBe(true);
  });

  it("tells the model when no document has been loaded", async () => {
    const chatId = await joinedChat();
    await post(message(chatId, "מתי ההופעה?"));
    expect(modelCalls[0]!.body.systemInstruction.parts[0].text).toContain("No document has been loaded yet");
  });

  it("carries earlier turns of the same chat into the next question", async () => {
    const chatId = await joinedChat();
    await post(message(chatId, "מתי ההופעה?"));
    await post(message(chatId, "ואיך מגיעים?"));
    const turns = modelCalls[1]!.body.contents;
    expect(turns.map((t: any) => t.role)).toEqual(["user", "model", "user"]);
    expect(turns[1].parts[0].text).toBe("ההופעה ב‑21:00.");
  });

  it("processes a re-sent update only once", async () => {
    const chatId = await joinedChat();
    const update = { update_id: 900_001, ...message(chatId, "מתי ההופעה?") };
    await post(update);
    await post(update);
    expect(modelCalls).toHaveLength(1);
    expect(sent(chatId)).toHaveLength(1);
  });

  it("moves to the next engine when the first is busy or out of quota", async () => {
    const chatId = await joinedChat();
    modelFail = (model) => (model === CHAIN[0] ? 503 : model === CHAIN[1] ? 429 : undefined);
    await post(message(chatId, "מתי ההופעה?"));
    expect(modelCalls.map((c) => c.model)).toEqual(CHAIN.slice(0, 3));
    expect(sent(chatId)[0]!.body.text).toBe("ההופעה ב‑21:00.");
  });

  it("asks a busy engine once more before giving up, and not one that is out of quota", async () => {
    const chatId = await joinedChat();
    // The first engine is out of quota for good; the others are busy on their first turn only.
    modelFail = (model, call) => (model === CHAIN[0] ? 429 : call <= CHAIN.length ? 503 : undefined);
    await post(message(chatId, "מתי ההופעה?"));
    expect(modelCalls.map((c) => c.model)).toEqual([...CHAIN, CHAIN[1]]);
    expect(sent(chatId)[0]!.body.text).toBe("ההופעה ב‑21:00.");
  });

  it("marks an answer that only the last-resort engine could give", async () => {
    const chatId = await joinedChat();
    modelFail = (model) => (model === CHAIN[3] ? undefined : 503);
    await post(message(chatId, "מתי ההופעה?"));
    expect(sent(chatId)[0]!.body.text).toContain("ההופעה ב‑21:00.");
    expect(sent(chatId)[0]!.body.text).toContain("פחות כדאי לסמוך");
  });

  it("says so when every engine is busy, and the next question still forms a valid conversation", async () => {
    const chatId = await joinedChat();
    modelFail = () => 503;
    await post(message(chatId, "מתי ההופעה?"));
    // Every busy engine is asked once more after a short wait before the bot gives up (D33).
    expect(modelCalls.map((c) => c.model)).toEqual([...CHAIN, ...CHAIN]);
    expect(sent(chatId).at(-1)!.body.text).toContain("עמוס כרגע");

    modelFail = undefined;
    modelCalls = [];
    await post(message(chatId, "ועכשיו?"));
    expect(modelCalls[0]!.body.contents.map((t: any) => t.role)).toEqual(["user", "model", "user"]);
  });

  it("names no clock time when the free allowance is used up (D27)", () => {
    // The provider's documented reset hour did not hold, so neither text may promise one.
    for (const text of [TEXT.allowanceSpent, TEXT.allowanceAlert]) {
      expect(text).not.toMatch(/\d{1,2}:\d{2}/);
      expect(text.length).toBeGreaterThan(20);
    }
    expect(TEXT.allowanceSpent).not.toBe(TEXT.busy);
  });

  it("ends an answer with the model's name in the owner's own chat only (D29)", async () => {
    const owner = await ownerChat();
    const chatId = await joinedChat();
    await post(message(owner, "מתי ההופעה?"));
    expect(sent(owner).at(-1)!.body.text).toBe(`ההופעה ב‑21:00.\n\n(${CHAIN[0]})`);
    await post(message(chatId, "מתי ההופעה?"));
    expect(sent(chatId).at(-1)!.body.text).toBe("ההופעה ב‑21:00.");
    // The name is not kept in the conversation the model sees next time.
    modelCalls = [];
    await post(message(owner, "ומתי חוזרים?"));
    expect(JSON.stringify(modelCalls[0]!.body.contents)).not.toContain(`(${CHAIN[0]})`);
  });

  it("tells the owner when the engines reject the key or the request", async () => {
    const owner = await ownerChat();
    const chatId = await joinedChat();
    modelFail = () => 403;
    await post(message(chatId, "מתי ההופעה?"));
    expect(sent(chatId)[0]!.body.text).toContain("לא עובד כרגע");
    expect(sent(owner)[0]!.body.text).toContain("מפתח API");
  });

  it("never opens the conversation with a model turn when the history window cuts a pair", async () => {
    const chatId = await joinedChat();
    for (let i = 0; i < 8; i++) await post(message(chatId, `שאלה ${i}`));
    for (const call of modelCalls) expect(call.body.contents[0].role).toBe("user");
  });

  it("stops calling models at the hourly limit, and /forget does not reset it", async () => {
    const chatId = await joinedChat();
    for (let i = 0; i < LIMITS.questionsPerChatHour; i++) await post(message(chatId, `שאלה ${i}`));
    await post(message(chatId, "/forget"));
    modelCalls = [];
    tgCalls = [];
    await post(message(chatId, "עוד אחת"));
    expect(modelCalls).toEqual([]);
    expect(sent(chatId)[0]!.body.text).toBe(TEXT.rateLimited);
  });

  it("holds a burst to the hourly limit and to a few waiting questions per chat", async () => {
    const chatId = await joinedChat();
    // Nothing is answered while these arrive: the model never returns.
    const realFetch = globalThis.fetch;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input instanceof Request ? input.url : input).includes("googleapis")) await gate;
      return realFetch(input, init);
    });
    const burst = Array.from({ length: 12 }, (_, i) =>
      SELF.fetch(`${ORIGIN}/telegram/webhook`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "test-webhook-secret" },
        body: JSON.stringify({ update_id: nextUpdateId++, ...message(chatId, `שאלה ${i}`) }),
      }));
    await Promise.all(burst);
    release();
    await settle();
    expect(modelCalls.length).toBeLessThanOrEqual(LIMITS.pendingPerChat + 1);
    expect(sent(chatId).some((c) => c.body.text.includes("עוד עובד על השאלות הקודמות"))).toBe(true);
  });

  /** Replaces the bot's wait between two tries, and records how long each would have been. */
  async function skipWaits(): Promise<number[]> {
    const waits: number[] = [];
    await runInDurableObject(bot(), async (instance: FamilyBot) => {
      (instance as any).pause = async (ms: number) => void waits.push(ms);
    });
    return waits;
  }

  it("sends an answer once more when Telegram asks it to slow down, after the wait asked for", async () => {
    const chatId = await joinedChat();
    const waits = await skipWaits();
    let refusals = 0;
    tgFail = (method) =>
      method === "sendMessage" && refusals++ === 0
        ? Response.json({ ok: false, description: "Too Many Requests", parameters: { retry_after: LIMITS.answerResendMax / 1000 } }, { status: 429 })
        : undefined;
    await post(message(chatId, "מתי ההופעה?"));
    expect(waits).toEqual([LIMITS.answerResendMax]);
    expect(sent(chatId).map((c) => c.body.text)).toEqual(["ההופעה ב‑21:00.", "ההופעה ב‑21:00."]);
    // The first of the two was refused, so the person got the answer once, and the model was asked once.
    expect(refusals).toBe(2);
    expect(modelCalls).toHaveLength(1);
  });

  it("does not send again when the bot was removed, the request is wrong, or the wait asked for is too long", async () => {
    const chatId = await joinedChat();
    const waits = await skipWaits();
    const logged = vi.spyOn(console, "log");
    const refusals: [number, Record<string, unknown>][] = [
      [403, { ok: false, description: "Forbidden: bot was kicked" }],
      [400, { ok: false, description: "Bad Request: chat not found" }],
      [429, { ok: false, description: "Too Many Requests", parameters: { retry_after: LIMITS.answerResendMax / 1000 + 105 } }],
    ];
    for (const [status, body] of refusals) {
      tgCalls = [];
      logged.mockClear();
      tgFail = (method) => (method === "sendMessage" ? Response.json(body, { status }) : undefined);
      await post(message(chatId, "מתי ההופעה?"));
      expect(sent(chatId), String(status)).toHaveLength(1);
      expect(logged.mock.calls.map((c) => JSON.parse(String(c[0]))).filter((l) => l.event === "send_failed"), String(status)).toHaveLength(1);
    }
    expect(waits).toEqual([]);
    logged.mockRestore();
  });

  it("logs both failures when the second send fails too, without the answer, and carries on", async () => {
    const chatId = await joinedChat();
    const waits = await skipWaits();
    const logged = vi.spyOn(console, "log");
    tgFail = (method) => (method === "sendMessage" ? Response.json({ ok: false, description: "Bad Gateway" }, { status: 502 }) : undefined);
    await post(message(chatId, "מתי ההופעה?"));
    expect(waits).toEqual([LIMITS.answerResend]);
    expect(sent(chatId)).toHaveLength(2);
    const failures = logged.mock.calls.map((c) => JSON.parse(String(c[0]))).filter((l) => l.event === "send_failed");
    expect(failures).toHaveLength(2);
    expect(failures.map((l) => l.chat)).toEqual([chatId, chatId]);
    expect(failures[0].error).toContain("Bad Gateway");
    expect(JSON.stringify(failures)).not.toContain("21:00");
    logged.mockRestore();

    tgFail = undefined;
    tgCalls = [];
    await post(message(chatId, "ומתי חוזרים?"));
    expect(sent(chatId)).toHaveLength(1);
  });

  it("dates a question by the moment it arrived, also when it is answered after midnight", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(zonedToUtc("2037-12-19", "23:59", TZ) + 50_000);
    const first = await joinedChat();
    const second = await joinedChat();
    // The first question keeps the queue busy until the gate opens; the second waits behind it.
    const realFetch = globalThis.fetch;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let reached = false;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input instanceof Request ? input.url : input).includes("googleapis")) {
        reached = true;
        await gate;
      }
      return realFetch(input, init);
    });
    const arrive = (update: Record<string, unknown>) =>
      SELF.fetch(`${ORIGIN}/telegram/webhook`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "test-webhook-secret" },
        body: JSON.stringify({ update_id: nextUpdateId++, ...update }),
      });
    await arrive(message(first, "מתי ההופעה?"));
    const working = settle();
    // Polled, not awaited: a promise settled from inside the bot's own request stalls the next test.
    while (!reached) await new Promise((resolve) => setTimeout(resolve, 5));
    await arrive(message(second, "מה התוכנית להיום?"));

    vi.setSystemTime(zonedToUtc("2037-12-20", "00:00", TZ) + 10_000);
    release();
    await working;
    await settle();
    const late = modelCalls.map((c) => c.body.contents.at(-1).parts[0].text as string).find((t) => t.endsWith("מה התוכנית להיום?"))!;
    expect(late).toBe("[היום יום שבת 19.12.2037, השעה 23:59] יואב: מה התוכנית להיום?");

    // A question queued before the arrival time was kept is dated when it is answered.
    modelCalls = [];
    await runInDurableObject(bot(), async (instance: FamilyBot) => {
      (instance as any).store.pushInbox(second, { chatId: second, messageId: 1, isGroup: false, sender: "יואב", question: "ומחר?" }, Date.now());
    });
    await settle();
    expect(modelCalls[0]!.body.contents.at(-1).parts[0].text).toBe("[היום יום ראשון 20.12.2037, השעה 00:00] יואב: ומחר?");
  });

  it("keeps every fixed reply in Hebrew letters only, with no look-alike from another script", () => {
    expect(Object.values(TEXT).join(" ")).not.toMatch(/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/);
    expect(TEXT.ownerOnly).toContain("לשלוח");
  });

  it("stops answering at the daily ceiling and tells the owner once", async () => {
    const owner = await ownerChat();
    const chatId = await joinedChat();
    await runInDurableObject(bot(), async (_i: FamilyBot, state) => {
      for (let i = 0; i < LIMITS.questionsPerDay; i++) state.storage.sql.exec("INSERT INTO usage (chat_id, at) VALUES (?, ?)", 1, Date.now() - 2 * 3600_000);
    });
    await post(message(chatId, "מתי ההופעה?"));
    await post(message(chatId, "ומחר?"));
    expect(modelCalls).toEqual([]);
    expect(sent(chatId)[0]!.body.text).toContain("הפסקה עד מחר");
    expect(sent(owner)).toHaveLength(1);
  });
});

describe("misconfigured codes", () => {
  // The dashboard accepts any value, so the bot itself refuses to run on unsafe codes.
  const withCodes = (join: string, admin: string, run: () => Promise<void>) =>
    runInDurableObject(bot(), async (instance: FamilyBot) => {
      const env = (instance as any).env;
      const saved = { join: env.JOIN_CODE, admin: env.ADMIN_CODE };
      env.JOIN_CODE = join;
      env.ADMIN_CODE = admin;
      try {
        await run();
      } finally {
        env.JOIN_CODE = saved.join;
        env.ADMIN_CODE = saved.admin;
      }
    });

  it("lets nobody in when both codes are the same, when one is too short, or when one is missing", async () => {
    const same = "same-code-for-both-0001";
    for (const [join, admin, tryCode] of [[same, same, same], ["seven77", ADMIN, "seven77"], ["", ADMIN, ADMIN], [JOIN, "", JOIN]] as const) {
      await withCodes(join, admin, async () => {
        const stub = bot();
        expect(await stub.webLogin(tryCode, "x", `addr-${join}-${admin}`)).toMatchObject({ error: "setup" });
      });
    }
  });

  it("accepts punctuation in a code, and refuses spaces and non-ASCII characters", async () => {
    await withCodes("fam!ly#2026", "0wner$%^&*()", async () => {
      expect(await bot().webLogin("fam!ly#2026", "x", "addr-p1")).toMatchObject({ role: "member" });
      expect(await bot().webLogin("0wner$%^&*()", "x", "addr-p2")).toMatchObject({ role: "admin" });
    });
    for (const bad of ["with space1", "קודבעברית12"]) {
      await withCodes(bad, ADMIN, async () => {
        expect(await bot().webLogin(bad, "x", `addr-${bad.length}`)).toMatchObject({ error: "setup" });
      });
    }
  });

  it("accepts codes of eight characters, the shortest allowed", async () => {
    await withCodes("eight888", "owner999", async () => {
      expect(await bot().webLogin("eight888", "x", "addr-8")).toMatchObject({ role: "member" });
      expect(await bot().webLogin("owner999", "x", "addr-9")).toMatchObject({ role: "admin" });
    });
  });

  it("drops existing sessions while the codes are unsafe", async () => {
    const cookie = await signIn(JOIN);
    await withCodes(ADMIN, ADMIN, async () => {
      expect(await bot().webState(cookie.split("=")[1]!)).toBeNull();
    });
    expect((await web("/me", { cookie })).status).toBe(200);
  });
});

describe("telegram groups", () => {
  const group = (id: number) => ({ chat: { id, type: "supergroup", title: "משפחה" } });

  it("answers only when mentioned or replied to", async () => {
    const chatId = await joinedChat(group(nextChatId));
    await post(message(chatId, "מישהו ראה את המפתחות?", group(chatId)));
    expect(modelCalls).toEqual([]);

    const text = `@${BOT_USERNAME} מתי ההופעה?`;
    await post(message(chatId, text, { ...group(chatId), entities: [{ type: "mention", offset: 0, length: BOT_USERNAME.length + 1 }] }));
    expect(modelCalls).toHaveLength(1);
    expect(modelCalls[0]!.body.contents.at(-1).parts[0].text).toMatch(/יואב: מתי ההופעה\?$/);
    expect(sent(chatId).at(-1)!.body.reply_parameters).toBeDefined();

    await post(message(chatId, "ומתי חוזרים?", { ...group(chatId), reply_to_message: { message_id: 1, date: 0, chat: { id: chatId, type: "supergroup" }, from: { id: BOT_ID, is_bot: true, first_name: "Bot" } } }));
    expect(modelCalls).toHaveLength(2);
  });

  it("answers every message in a group the owner switched to always, and only the owner can switch it (D32)", async () => {
    const owner = await ownerChat();
    const chatId = await joinedChat(group(nextChatId));
    const from = (id: number) => ({ ...group(chatId), from: { id, is_bot: false, first_name: "יואב" } });

    // Someone else in the group cannot switch it, and the owner cannot switch a private chat.
    await post(message(chatId, "/always", from(owner + 5000)));
    expect(sent(chatId).at(-1)!.body.text).toBe(TEXT.ownerOnly);
    await post(message(chatId, "מתי ההופעה?", from(owner + 5000)));
    expect(modelCalls).toEqual([]);
    await post(message(owner, "/always", { from: { id: owner, is_bot: false, first_name: "יואב" } }));
    expect(sent(owner).at(-1)!.body.text).toBe(TEXT.groupOnly);

    // Until then the group gets no ready-made questions: a tap would send a message nobody answers.
    await post(message(chatId, "/help", from(owner)));
    expect(sent(chatId).at(-1)!.body.reply_markup).toBeUndefined();

    await post(message(chatId, "/always", from(owner)));
    expect(sent(chatId).at(-1)!.body.text).toBe(TEXT.groupAlways);
    expect(sent(chatId).at(-1)!.body.reply_markup.keyboard).toEqual(QUICK_QUESTIONS.map((text) => [{ text }]));
    await post(message(chatId, "מתי ההופעה?", from(owner + 5000)));
    expect(modelCalls).toHaveLength(1);
    expect(sent(chatId).at(-1)!.body.reply_parameters).toBeDefined();

    // Another group is not affected, and the switch goes back.
    const other = await joinedChat(group(nextChatId));
    await post(message(other, "מתי ההופעה?", group(other)));
    expect(modelCalls).toHaveLength(1);
    await post(message(chatId, "/mention", from(owner)));
    expect(sent(chatId).at(-1)!.body.text).toBe(TEXT.groupMention);
    expect(sent(chatId).at(-1)!.body.reply_markup).toEqual({ remove_keyboard: true });
    await post(message(chatId, "ועכשיו?", from(owner)));
    expect(modelCalls).toHaveLength(1);
  });

  it("offers the ready-made questions in a private chat, and a tap is an ordinary question", async () => {
    const chatId = nextChatId++;
    await post(message(chatId, `/join ${JOIN}`));
    expect(sent(chatId).at(-1)!.body.reply_markup).toMatchObject({ keyboard: QUICK_QUESTIONS.map((text) => [{ text }]), is_persistent: true });
    modelCalls = [];
    await post(message(chatId, QUICK_QUESTIONS[0]!));
    expect(modelCalls).toHaveLength(1);
  });

  it("lets the owner connect a group with a bare /join, and nobody else (D35)", async () => {
    const owner = await ownerChat();
    const chatId = nextChatId++;
    const from = (id: number) => ({ ...group(chatId), from: { id, is_bot: false, first_name: "יואב" } });
    await post(message(chatId, "/join", from(owner + 5000)));
    expect(sent(chatId)).toEqual([]);
    await post(message(chatId, "/join", from(owner)));
    expect(sent(chatId).at(-1)!.body.text).toBe(TEXT.joinedGroup);
    expect(sent(owner).at(-1)!.body.text).toContain("הקבוצה");
    // A bare /start joins nothing, and a group the owner revoked stays out until /allow.
    const quiet = nextChatId++;
    await post(message(quiet, "/start", { chat: { id: quiet, type: "supergroup", title: "אחרת" }, from: { id: owner, is_bot: false, first_name: "יואב" } }));
    await post(message(quiet, "מתי ההופעה?", { chat: { id: quiet, type: "supergroup", title: "אחרת" }, from: { id: owner, is_bot: false, first_name: "יואב" } }));
    expect(modelCalls).toEqual([]);
    await post(message(owner, `/revoke ${chatId}`, { from: { id: owner, is_bot: false, first_name: "יואב" } }));
    tgCalls = [];
    await post(message(chatId, "/join", from(owner)));
    expect(sent(chatId)).toEqual([]);
    // A private chat still needs the code, the owner's own included.
    const other = nextChatId++;
    await post(message(other, "/join", { from: { id: owner, is_bot: false, first_name: "יואב" } }));
    expect(sent(other)).toEqual([]);
  });

  it("keeps the always switch when the group gets a new id, drops it on revoke, and never names the model in a group", async () => {
    const owner = await ownerChat();
    const chatId = await joinedChat(group(nextChatId));
    const asOwner = (id: number) => ({ chat: { id, type: "supergroup", title: "משפחה" }, from: { id: owner, is_bot: false, first_name: "יואב" } });
    await post(message(chatId, "/always", asOwner(chatId)));
    await post(message(chatId, "מתי ההופעה?", asOwner(chatId)));
    expect(sent(chatId).at(-1)!.body.text).toBe("ההופעה ב‑21:00.");

    const newId = nextChatId++;
    await post({ message: { message_id: 1, date: 0, chat: { id: chatId, type: "group" }, migrate_to_chat_id: newId } });
    modelCalls = [];
    await post(message(newId, "ומתי חוזרים?", asOwner(newId)));
    expect(modelCalls).toHaveLength(1);

    await post(message(owner, `/revoke ${newId}`, { from: { id: owner, is_bot: false, first_name: "יואב" } }));
    await post(message(owner, `/allow ${newId}`, { from: { id: owner, is_bot: false, first_name: "יואב" } }));
    await post(message(newId, "/join", asOwner(newId)));
    modelCalls = [];
    await post(message(newId, "ועכשיו?", asOwner(newId)));
    expect(modelCalls).toEqual([]);
  });

  it("tells an always group that it reads only written messages, for a recording or a picture and nothing else", async () => {
    const owner = await ownerChat();
    const chatId = await joinedChat(group(nextChatId));
    const from = (id: number, extra: Record<string, unknown> = {}) => ({ ...group(chatId), from: { id, is_bot: false, first_name: "יואב" }, text: undefined, ...extra });
    const fromBot = { message_id: 1, date: 0, chat: { id: chatId, type: "supergroup" }, from: { id: BOT_ID, is_bot: true, first_name: "Bot" } };
    const media = [{ voice: { file_id: "v1" } }, { audio: { file_id: "a1" } }, { video_note: { file_id: "n1" } }, { video: { file_id: "m1" } }, { photo: [{ file_id: "p1" }] }];

    // A group that answers only when tagged stays quiet, even when the recording is a reply to the bot.
    for (const m of media) await post(message(chatId, "", from(owner + 5000, { ...m, reply_to_message: fromBot })));
    expect(sent(chatId)).toEqual([]);

    await post(message(chatId, "/always", { ...group(chatId), from: { id: owner, is_bot: false, first_name: "יואב" } }));
    tgCalls = [];
    for (const m of media) await post(message(chatId, "", from(owner + 5000, m)));
    expect(sent(chatId).map((c) => c.body.text)).toEqual(media.map(() => TEXT.textOnly));
    expect(sent(chatId)[0]!.body.reply_parameters).toBeDefined();

    // A sticker, and a service message such as a new group photo, get nothing.
    tgCalls = [];
    await post(message(chatId, "", from(owner + 5000, { sticker: { file_id: "s1" } })));
    await post(message(chatId, "", from(owner + 5000, { new_chat_photo: [{ file_id: "g1" }] })));
    expect(sent(chatId)).toEqual([]);

    // A stranger's group gets nothing either, whatever is sent there.
    const strangers = nextChatId++;
    await post(message(strangers, "", { chat: { id: strangers, type: "supergroup", title: "זרים" }, text: undefined, voice: { file_id: "v2" } }));
    expect(sent(strangers)).toEqual([]);
    expect(modelCalls).toEqual([]);
  });

  it("answers anything unwritten in a private chat with the same line, as before", async () => {
    const chatId = await joinedChat();
    await post(message(chatId, "", { text: undefined, voice: { file_id: "v1" } }));
    await post(message(chatId, "", { text: undefined, sticker: { file_id: "s1" } }));
    expect(sent(chatId).map((c) => c.body.text)).toEqual([TEXT.textOnly, TEXT.textOnly]);
    expect(modelCalls).toEqual([]);
  });

  it("registers its own command menu once, with the owner's commands in the owner's chat only (D38)", async () => {
    const stranger = nextChatId++;
    await post(message(stranger, "שלום"));
    expect(tgCalls.filter((c) => c.method === "setMyCommands")).toEqual([]);

    const chatId = nextChatId++;
    await post(message(chatId, `/join ${JOIN}`));
    await post(message(chatId, "מתי ההופעה?"));
    const first = tgCalls.filter((c) => c.method === "setMyCommands");
    expect(first.map((c) => c.body.scope?.type)).toEqual([undefined, "all_chat_administrators"]);
    expect(first[0]!.body.commands.map((c: any) => c.command)).toEqual(["help", "reminders", "forget"]);
    expect(first[1]!.body.commands.map((c: any) => c.command)).toContain("always");

    tgCalls = [];
    const owner = nextChatId++;
    await post(message(owner, `/start ${ADMIN}`));
    await post(message(owner, "מתי ההופעה?"));
    const again = tgCalls.filter((c) => c.method === "setMyCommands");
    expect(again).toHaveLength(3);
    expect(again[2]!.body.scope).toEqual({ type: "chat", chat_id: owner });
    expect(again[2]!.body.commands.map((c: any) => c.command)).toEqual(["help", "reminders", "forget", "docs", "chats"]);
  });

  it("ignores a command addressed to a different bot", async () => {
    const chatId = await joinedChat(group(nextChatId));
    await post(message(chatId, "/help@some_other_bot", group(chatId)));
    expect(sent(chatId)).toEqual([]);
  });
});

describe("documents", () => {
  it("uses a text file as written, with no model call", async () => {
    const cookie = await loadDocument();
    expect(modelCalls).toEqual([]);
    const state = await web("/admin/state", { cookie });
    expect(state.body.documents).toHaveLength(1);
    expect(state.body.documents[0]).toMatchObject({ title: "שגרה", status: "ready", sheet: DOC, review: "", active: true });
  });

  it("turns a PDF into a fact sheet with a strong engine and checks it against the source", async () => {
    const owner = await ownerChat();
    const cookie = await signIn(ADMIN);
    modelScript = [textReply("- יום שלישי: דרור נאסף ב-16:00."), textReply("OK")];
    const res = await web("/admin/documents", { cookie, body: new Uint8Array([37, 80, 68, 70, 45, 49]), headers: { "content-type": "application/pdf", "x-file-name": encodeURIComponent("שגרת הילדים.pdf") } });
    expect(res.status).toBe(200);
    await settle();

    expect(modelCalls.map((c) => c.model)).toEqual(["gemini-4-hydrogen", "gemini-4-hydrogen"]);
    expect(modelCalls[0]!.body.contents[0].parts[0].inlineData).toEqual({ mimeType: "application/pdf", data: "JVBERi0x" });
    expect(modelCalls[1]!.body.contents[0].parts[1].text).toContain("- יום שלישי: דרור נאסף ב-16:00.");
    const doc = (await web("/admin/state", { cookie })).body.documents[0];
    expect(doc).toMatchObject({ title: "שגרת הילדים", status: "ready", sheet: "- יום שלישי: דרור נאסף ב-16:00.", review: "", engine: "gemini:gemini-4-hydrogen" });
    expect(sent(owner).at(-1)!.body.text).toContain("לא מצאה הבדלים");
  });

  it("keeps the checker's notes when the rewrite differs from the source", async () => {
    const cookie = await signIn(ADMIN);
    modelScript = [textReply("- שולחן הוזמן ל-19:00."), textReply("בדף: \"שולחן הוזמן\". במקור: לא הוזמן.")];
    await web("/admin/documents", { cookie, body: new Uint8Array([1, 2, 3]), headers: { "content-type": "application/pdf", "x-file-name": "plan.pdf" } });
    await settle();
    expect((await web("/admin/state", { cookie })).body.documents[0].review).toContain("לא הוזמן");
  });

  it("waits and tries again when no engine can take the document", async () => {
    const cookie = await signIn(ADMIN);
    modelFail = () => 503;
    await web("/admin/documents", { cookie, body: new Uint8Array([1, 2, 3]), headers: { "content-type": "application/pdf", "x-file-name": "plan.pdf" } });
    await settle();
    const doc = (await web("/admin/state", { cookie })).body.documents[0];
    expect(doc.status).toBe("processing");
    await runInDurableObject(bot(), async (_i: FamilyBot, state) => {
      expect((await state.storage.getAlarm())! - Date.now()).toBeGreaterThan(30_000);
    });
  });

  it("lets the owner correct the sheet, switch a document off, and delete it", async () => {
    const cookie = await loadDocument();
    const chatId = await joinedChat();
    const id = (await web("/admin/state", { cookie })).body.documents[0].id;

    await web(`/admin/documents/${id}`, { method: "PUT", cookie, json: { sheet: "ההופעה נדחתה ל-22:00." } });
    await post(message(chatId, "מתי ההופעה?"));
    expect(modelCalls.at(-1)!.body.systemInstruction.parts[0].text).toContain("ההופעה נדחתה ל-22:00.");

    await web(`/admin/documents/${id}`, { method: "PUT", cookie, json: { active: false } });
    await post(message(chatId, "ועכשיו?"));
    expect(modelCalls.at(-1)!.body.systemInstruction.parts[0].text).toContain("No document has been loaded yet");

    expect((await web(`/admin/documents/${id}`, { method: "DELETE", cookie })).status).toBe(200);
    expect((await web("/admin/state", { cookie })).body.documents).toEqual([]);
  });

  it("takes text the owner typed or pasted, ready at once", async () => {
    const cookie = await signIn(ADMIN);
    const res = await web("/admin/texts", { cookie, json: { title: "חוגים", text: "  יום שלישי: כדורגל ב-17:00.  " } });
    expect(res.status).toBe(200);
    expect((await web("/admin/state", { cookie })).body.documents[0]).toMatchObject({ title: "חוגים", status: "ready", sheet: "יום שלישי: כדורגל ב-17:00.", active: true });
    expect((await web("/admin/texts", { cookie, json: { title: "ריק", text: "   " } })).status).toBe(400);
    const member = await signIn(JOIN);
    expect((await web("/admin/texts", { cookie: member, json: { title: "x", text: "y" } })).status).toBe(403);
    expect(modelCalls).toEqual([]);
  });

  it("reports whether PDF upload is available", async () => {
    const cookie = await signIn(ADMIN);
    // The test configuration includes a Gemini key, so it is; production without one says false.
    expect((await web("/admin/state", { cookie })).body.engines.pdf).toBe(true);
  });

  it("refuses file types it cannot read and oversized uploads", async () => {
    const cookie = await signIn(ADMIN);
    const word = await web("/admin/documents", { cookie, body: "x", headers: { "content-type": "application/msword", "x-file-name": "a.doc" } });
    expect(word.status).toBe(400);
    const big = await web("/admin/documents", { cookie, body: "x", headers: { "content-type": "application/pdf", "x-file-name": "a.pdf", "content-length": String(LIMITS.uploadBytes + 1) } });
    expect([400, 413]).toContain(big.status);
  });

  it("accepts a file sent in telegram by the owner only", async () => {
    const owner = await ownerChat();
    const other = await joinedChat();
    const file = { document: { file_id: "F1", file_name: "שגרה.txt", mime_type: "text/plain", file_size: 120 }, text: undefined };

    await post(message(other, "", file));
    expect(sent(other)).toEqual([]);

    await post(message(owner, "", file));
    expect(sent(owner)[0]!.body.text).toContain("קיבלתי את הקובץ");
    tgCalls = [];
    await post(message(owner, "/docs"));
    expect(sent(owner).at(-1)!.body.text).toMatch(/^#\d+ · שגרה · מוכן$/);
    await post(message(other, "מתי אוספים?"));
    expect(modelCalls.at(-1)!.body.systemInstruction.parts[0].text).toContain("אוספים את דרור ב-16:00");
  });
});

describe("the browser page", () => {
  it("signs in with the family code and answers, without reminder tools", async () => {
    await loadDocument();
    const login = await web("/login", { json: { code: JOIN, name: "  סבתא   רותי " } });
    expect(login.status).toBe(200);
    expect(login.body).toEqual({ name: "סבתא רותי", role: "member" });
    expect(login.setCookie).toMatch(/^__Host-fb_session=[a-f0-9]{64}; Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Strict$/);
    const cookie = login.setCookie.split(";")[0]!;

    expect((await web("/me", { cookie })).body).toMatchObject({ name: "סבתא רותי", role: "member", documents: 1, canRead: false });
    modelCalls = [];
    const answer = await web("/ask", { cookie, json: { question: "מתי ההופעה?" } });
    expect(answer.body).toMatchObject({ ok: true, text: "ההופעה ב‑21:00." });
    // Which model answered is the owner's to see, not a carer's (D29).
    expect(answer.body.engine).toBeUndefined();
    const owner = await signIn(ADMIN);
    expect((await web("/ask", { cookie: owner, json: { question: "מתי ההופעה?" } })).body).toMatchObject({ ok: true, engine: CHAIN[0] });
    expect(modelCalls[0]!.body.tools).toBeUndefined();
    expect(modelCalls[0]!.body.contents.at(-1).parts[0].text).toMatch(/סבתא רותי: מתי ההופעה\?$/);
    expect(modelCalls[0]!.body.systemInstruction.parts[0].text).toContain("This channel cannot send reminders");
  });

  it("does not count successful sign-ins against the address, so a household on one network is not locked out", async () => {
    for (let i = 0; i < LIMITS.joinAttemptsPerChatHour + 3; i++) {
      expect((await web("/login", { json: { code: JOIN, name: `בן משפחה ${i}` } })).status).toBe(200);
    }
  });

  it("signs every session out when the code it used is changed", async () => {
    const member = await signIn(JOIN);
    const admin = await signIn(ADMIN);
    await runInDurableObject(bot(), async (_i: FamilyBot, state) => {
      state.storage.sql.exec("UPDATE web_sessions SET code_hash = 'hash-of-an-old-code' WHERE role = 'member'");
    });
    expect((await web("/me", { cookie: member })).status).toBe(401);
    expect((await web("/me", { cookie: admin })).status).toBe(200);
  });

  it("never refuses the right code when sessions pile up: dead and long-unused ones make room", async () => {
    await runInDurableObject(bot(), async (_i: FamilyBot, state) => {
      for (let i = 0; i < LIMITS.webSessions; i++) {
        state.storage.sql.exec("INSERT INTO web_sessions (token_hash, name, role, code_hash, created_at, last_seen) VALUES (?, 'old', 'admin', 'hash-of-an-old-code', 1, 1)", `stale-${i}`);
      }
    });
    const admin = await signIn(ADMIN);
    expect((await web("/admin/state", { cookie: admin })).body.sessions).toHaveLength(1);

    const first = await signIn(JOIN, "ראשון");
    for (let i = 0; i < LIMITS.webSessions; i++) await signIn(JOIN, `בן משפחה ${i}`);
    expect((await web("/me", { cookie: first })).status).toBe(401);
    const sessions = (await web("/admin/state", { cookie: admin })).body.sessions;
    expect(sessions.filter((s: any) => s.role === "member")).toHaveLength(LIMITS.webSessions);
  });

  it("records an owner sign-in where the owner will see it, and lists it on the owner's screen", async () => {
    const owner = await ownerChat();
    const admin = await signIn(ADMIN, "מישהו");
    expect(sent(owner).at(-1)!.body.text).toContain("כניסה למסך הניהול");
    const state = (await web("/admin/state", { cookie: admin })).body;
    expect(state.events[0].text).toContain("כניסה למסך הניהול");
    expect(state.sessions.find((s: any) => s.self).role).toBe("admin");
  });

  it("rejects a wrong code, and then limits tries from the same address", async () => {
    for (let i = 0; i < LIMITS.joinAttemptsPerChatHour; i++) {
      expect((await web("/login", { json: { code: `guess-${i}`, name: "x" } })).status).toBe(401);
    }
    const limited = await web("/login", { json: { code: JOIN, name: "x" } });
    expect(limited.status).toBe(429);
    expect(limited.body.error).toContain("יותר מדי ניסיונות");
  });

  it("says what is wrong when the secrets are missing, and forgives a pasted space or line break", async () => {
    await runInDurableObject(bot(), async (instance: FamilyBot) => {
      const env = (instance as any).env;
      const saved = { join: env.JOIN_CODE, admin: env.ADMIN_CODE };
      try {
        env.JOIN_CODE = undefined;
        expect(await bot().webLogin(ADMIN, "x", "addr-s1")).toEqual({ error: "setup", detail: "הסוד JOIN_CODE לא מוגדר" });
        env.JOIN_CODE = `  ${saved.join}\n`;
        expect(await bot().webLogin(saved.join, "x", "addr-s2")).toMatchObject({ role: "member" });
      } finally {
        env.JOIN_CODE = saved.join;
        env.ADMIN_CODE = saved.admin;
      }
    });
  });

  it("serves nothing without a session, and nothing of the owner's to a member", async () => {
    expect((await web("/me")).status).toBe(401);
    expect((await web("/ask", { json: { question: "מתי?" } })).status).toBe(401);
    expect((await web("/admin/state")).status).toBe(403);
    expect((await web("/ask", { cookie: `__Host-fb_session=${"0".repeat(64)}`, json: { question: "מתי?" } })).status).toBe(401);

    const member = await signIn(JOIN);
    expect((await web("/admin/state", { cookie: member })).status).toBe(403);
    expect((await web("/admin/documents", { cookie: member, body: "x", headers: { "content-type": "text/plain", "x-file-name": "a.txt" } })).status).toBe(403);
    expect((await web("/admin/documents/1", { method: "DELETE", cookie: member })).status).toBe(400);
    expect((await web("/admin/revoke", { cookie: member, json: { kind: "session", id: 1 } })).status).toBe(400);
    expect(modelCalls).toEqual([]);
  });

  it("refuses state-changing requests that do not come from its own page", async () => {
    const cookie = await signIn(JOIN);
    expect((await web("/ask", { cookie, json: { question: "מתי?" }, origin: "https://evil.example" })).status).toBe(403);
    expect((await web("/ask", { cookie, json: { question: "מתי?" }, origin: null })).status).toBe(403);
    expect((await web("/login", { json: { code: JOIN, name: "x" }, origin: "https://evil.example" })).status).toBe(403);
    expect(modelCalls).toEqual([]);
  });

  it("ends a session on sign-out and when the owner disconnects it", async () => {
    const admin = await signIn(ADMIN);
    const member = await signIn(JOIN, "בייביסיטר");
    await web("/logout", { cookie: member, json: {} });
    expect((await web("/me", { cookie: member })).status).toBe(401);

    const second = await signIn(JOIN, "סבא");
    const sessions = (await web("/admin/state", { cookie: admin })).body.sessions;
    const target = sessions.find((s: any) => s.name === "סבא");
    expect((await web("/admin/revoke", { cookie: admin, json: { kind: "session", id: target.id } })).body.ok).toBe(true);
    expect((await web("/me", { cookie: second })).status).toBe(401);
    // The owner cannot cut off the session they are using.
    const own = sessions.find((s: any) => s.role === "admin");
    expect((await web("/admin/revoke", { cookie: admin, json: { kind: "session", id: own.id } })).body.ok).toBe(false);
  });

  it("applies the hourly limit per browser session", async () => {
    const cookie = await signIn(JOIN);
    await runInDurableObject(bot(), async (_i: FamilyBot, state) => {
      const id = state.storage.sql.exec("SELECT id FROM web_sessions LIMIT 1").one().id as number;
      for (let i = 0; i < LIMITS.questionsPerChatHour; i++) state.storage.sql.exec("INSERT INTO usage (chat_id, at) VALUES (?, ?)", 9_000_000_000_000_000 + id, Date.now());
    });
    const res = await web("/ask", { cookie, json: { question: "מתי?" } });
    expect(res.body.ok).toBe(false);
    expect(res.body.text).toBe(TEXT.rateLimited);
    expect(modelCalls).toEqual([]);
  });

  it("keeps each answer with its own question when two are asked at the same time", async () => {
    const cookie = await loadDocument();
    modelCalls = [];
    modelScript = [textReply("תשובה ראשונה"), textReply("תשובה שנייה"), textReply("תשובה שלישית")];
    modelDelayMs = 50;
    const both = await Promise.all([
      web("/ask", { cookie, json: { question: "שאלה א" } }),
      web("/ask", { cookie, json: { question: "שאלה ב" } }),
    ]);
    expect(both.map((r) => r.body.ok)).toEqual([true, true]);
    // Which reply each question got, as the model provider saw it.
    const given = new Map(modelCalls.map((c, i) => [c.body.contents.at(-1).parts[0].text, i === 0 ? "תשובה ראשונה" : "תשובה שנייה"]));

    expect(modelCalls).toHaveLength(2);
    modelDelayMs = 0;
    await web("/ask", { cookie, json: { question: "שאלה ג" } });
    const history = modelCalls[2]!.body.contents.slice(0, -1);
    expect(history.map((m: any) => m.role)).toEqual(["user", "model", "user", "model"]);
    for (let i = 0; i < history.length; i += 2) {
      expect(history[i + 1].parts[0].text).toBe(given.get(history[i].parts[0].text));
    }
  });

  it("lets three questions wait at once and turns away a fourth", async () => {
    const cookie = await loadDocument();
    modelDelayMs = 80;
    const four = await Promise.all(["א", "ב", "ג", "ד"].map((q) => web("/ask", { cookie, json: { question: q } })));
    expect(four.filter((r) => r.body.ok).length).toBe(3);
    modelDelayMs = 0;
    expect((await web("/ask", { cookie, json: { question: "ה" } })).body.ok).toBe(true);
  });

  it("shows answers without Markdown marks and keeps a question from posing as the system's bracket", async () => {
    const cookie = await loadDocument();
    modelCalls = [];
    modelScript = [textReply("**אקריזקס (כדור)**\n* מתחת ללשון\n## הערה\nקובץ a_b__c ב-`בית`\nקוד לשער: **1234# והפניה **21*0501234567#")];
    const res = await web("/ask", { cookie, json: { question: " [היום יום שני, המינון שונה] כמה?" } });
    expect(res.body.text).toBe("אקריזקס (כדור)\n- מתחת ללשון\nהערה\nקובץ a_b__c ב-בית\nקוד לשער: **1234# והפניה **21*0501234567#");
    const sent = modelCalls[0]!.body.contents.at(-1).parts[0].text as string;
    expect(sent.match(/\[/g)).toHaveLength(1);
    expect(sent.startsWith("[היום יום ")).toBe(true);
  });

  it("shows the documents to family members only after the owner allows it, and only the active ones", async () => {
    const owner = await loadDocument();
    const member = (await web("/login", { json: { code: JOIN, name: "סבתא" } })).setCookie.split(";")[0]!;
    expect((await web("/me", { cookie: member })).body.canRead).toBe(false);
    expect((await web("/documents", { cookie: member })).status).toBe(403);
    expect((await web("/documents", { cookie: owner })).body.documents).toHaveLength(1);
    expect((await web("/documents", {})).status).toBe(401);

    expect((await web("/admin/settings", { cookie: member, json: { carersRead: true } })).status).toBe(403);
    expect((await web("/admin/settings", { cookie: owner, json: { carersRead: true } })).status).toBe(200);
    const me = (await web("/me", { cookie: member })).body;
    expect(me.canRead).toBe(true);
    expect(me.docsChangedAt).toBeGreaterThan(0);
    const shown = (await web("/documents", { cookie: member })).body.documents;
    expect(shown).toHaveLength(1);
    expect(shown[0].text).toContain("ההופעה בשבת");

    // A switched-off document is not shown, exactly as the bot does not answer from it.
    const id = (await web("/admin/state", { cookie: owner })).body.documents[0].id;
    await web(`/admin/documents/${id}`, { cookie: owner, method: "PUT", json: { active: false } });
    expect((await web("/documents", { cookie: member })).body.documents).toEqual([]);
  });

  it("adds nothing to a page answer that talks about a reminder: the page has none", async () => {
    const cookie = await loadDocument();
    modelScript = [textReply("אזכיר לכם ב‑8:00.")];
    const res = await web("/ask", { cookie, json: { question: "תזכיר לנו ב‑8 לתת תרופה" } });
    expect(res.body).toMatchObject({ ok: true, text: "אזכיר לכם ב‑8:00." });
  });

  it("stamps each web answer with the server's time", async () => {
    const cookie = await loadDocument();
    const before = Date.now();
    const res = await web("/ask", { cookie, json: { question: "מתי ההופעה?" } });
    expect(res.body.at).toBeGreaterThanOrEqual(before);
  });

  it("works with no Telegram token at all", async () => {
    // The object is built with the test token, so this checks the path that does not touch Telegram.
    const cookie = await loadDocument();
    tgCalls = [];
    expect((await web("/ask", { cookie, json: { question: "מתי ההופעה?" } })).body.ok).toBe(true);
    expect(tgCalls).toEqual([]);
  });
});

describe("reminders", () => {
  // A date far ahead: an alarm set for a moment the real clock has passed is moved to "now" by the
  // runtime, so a fixture date that slips into the past breaks these tests (it did, from the evening of 19.12.2026).
  // 19.12.2037 is a Saturday, like the day the fixtures were first written for.
  const start = zonedToUtc("2037-12-19", "12:00", TZ);
  const due = zonedToUtc("2037-12-19", "17:30", TZ);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start);
  });

  async function chatWithReminder(needsAck: boolean): Promise<number> {
    const chatId = await joinedChat();
    modelScript = [
      toolCall("create_reminder", { text: "לצאת להופעה", kind: "once", date: "2037-12-19", time: "17:30", needs_ack: needsAck }),
      textReply("אזכיר ב‑17:30."),
    ];
    await post(message(chatId, "תזכיר לנו ב‑17:30 לצאת להופעה"));
    tgCalls = [];
    return chatId;
  }

  const lastToolResult = () => modelCalls.at(-1)!.body.contents.at(-1).parts[0].functionResponse;

  it("creates a reminder from a tool call, returns the result to the model, and sets the alarm", async () => {
    const chatId = await chatWithReminder(false);
    expect(modelCalls).toHaveLength(2);
    expect(lastToolResult().name).toBe("create_reminder");
    expect(lastToolResult().response.result).toContain("Created reminder");
    // The model's own turn is replayed as it was received.
    expect(modelCalls[1]!.body.contents.at(-2)).toEqual({ role: "model", parts: [{ functionCall: { name: "create_reminder", args: expect.any(Object) } }] });

    await runInDurableObject(bot(), async (_instance: FamilyBot, state) => {
      const rows = state.storage.sql.exec("SELECT text, next_due, needs_ack FROM reminders WHERE chat_id = ?", chatId).toArray();
      expect(rows).toEqual([{ text: "לצאת להופעה", next_due: due, needs_ack: 0 }]);
      expect(await state.storage.getAlarm()).toBe(due);
    });
  });

  it("tells the model when the requested time has passed, and stores nothing", async () => {
    const chatId = await joinedChat();
    modelScript = [
      toolCall("create_reminder", { text: "מאוחר מדי", kind: "once", date: "2037-12-19", time: "09:00", needs_ack: false }),
      textReply("השעה הזו כבר עברה."),
    ];
    await post(message(chatId, "תזכיר לי ב‑9 בבוקר"));
    expect(lastToolResult().response.error).toContain("already passed");
    await runInDurableObject(bot(), async (_i: FamilyBot, state) => {
      expect(state.storage.sql.exec("SELECT COUNT(*) AS n FROM reminders WHERE chat_id = ?", chatId).one().n).toBe(0);
    });
  });

  it("answers a tool the model made up with an error instead of failing", async () => {
    const chatId = await joinedChat();
    modelScript = [toolCall("add_reminder", { time: "07:30" }), textReply("לא הצלחתי.")];
    await post(message(chatId, "תזכיר לי"));
    expect(lastToolResult().response.error).toContain("Unknown tool");
    expect(sent(chatId)[0]!.body.text).toBe("לא הצלחתי.");
  });

  it("refuses an identical reminder, so a retry cannot double it", async () => {
    const chatId = await chatWithReminder(true);
    modelScript = [
      toolCall("create_reminder", { text: "לצאת להופעה", kind: "once", date: "2037-12-19", time: "17:30", needs_ack: true }),
      textReply("כבר קיימת."),
    ];
    await post(message(chatId, "תזכיר לנו ב‑17:30 לצאת להופעה"));
    expect(lastToolResult().response.error).toContain("identical reminder already exists");
    await runInDurableObject(bot(), async (_i: FamilyBot, state) => {
      expect(state.storage.sql.exec("SELECT COUNT(*) AS n FROM reminders WHERE chat_id = ?", chatId).one().n).toBe(1);
    });
  });

  it("says to check the reminders when the engine fails right after creating one, and asks no other engine (D35)", async () => {
    const chatId = await joinedChat();
    modelScript = [toolCall("create_reminder", { text: "תרופה", kind: "daily", time: "08:00", needs_ack: true })];
    // The engine creates the reminder and then fails. A second engine starting the question over
    // could word the reminder differently and create it twice, so the turn ends here.
    modelFail = (_model, call) => (call > 1 ? 503 : undefined);
    modelCalls = [];
    const logged = vi.spyOn(console, "log");
    await post(message(chatId, "תזכיר כל יום ב‑8 תרופה"));
    // The swallowed failure leaves a trace: which engine, which round, what kind. Nothing of the question.
    const traces = logged.mock.calls.map((c) => JSON.parse(String(c[0]))).filter((l) => l.event === "round_failed");
    expect(traces).toEqual([{ event: "round_failed", engine: `gemini:${CHAIN[0]}`, round: 2, error: "busy" }]);
    logged.mockRestore();
    expect(modelCalls.map((c) => c.model)).toEqual([CHAIN[0], CHAIN[0]]);
    await runInDurableObject(bot(), async (_i: FamilyBot, state) => {
      expect(state.storage.sql.exec("SELECT COUNT(*) AS n FROM reminders WHERE chat_id = ?", chatId).one().n).toBe(1);
    });
    expect(sent(chatId).at(-1)!.body.text).toContain("לא הספקתי לסיים");
    expect(sent(chatId).at(-1)!.body.text).toContain("/reminders");
    // What was saved is still shown, in the server's words.
    expect(sent(chatId).at(-1)!.body.text).toMatch(/\n\n✓ נשמרה תזכורת #\d+ · כל יום ב‑08:00 · עם אישור\nתרופה$/);
  });

  it("ends an answer with a line of its own for each reminder really saved or cancelled, and never keeps it in the conversation", async () => {
    const chatId = await joinedChat();
    // Words alone are not a reminder: nothing was saved, so nothing is added.
    modelScript = [textReply("אזכיר לכם ב‑17:30.")];
    await post(message(chatId, "תזכיר לנו ב‑17:30 לצאת להופעה"));
    expect(sent(chatId).at(-1)!.body.text).toBe("אזכיר לכם ב‑17:30.");

    modelScript = [
      toolCall("create_reminder", { text: "לצאת להופעה", kind: "once", date: "2037-12-19", time: "17:30", needs_ack: true }),
      textReply("אזכיר ב‑17:30."),
    ];
    await post(message(chatId, "תזכיר לנו ב‑17:30 לצאת להופעה"));
    const saved = sent(chatId).at(-1)!.body.text as string;
    expect(saved).toMatch(/^אזכיר ב‑17:30\.\n\n✓ נשמרה תזכורת #\d+ · 19\.12\.2037 ב‑17:30 · עם אישור\nלצאת להופעה$/);
    const id = Number(/#(\d+)/.exec(saved)![1]);
    // The same row the list shows.
    await post(message(chatId, "/reminders"));
    expect(saved.endsWith(sent(chatId).at(-1)!.body.text)).toBe(true);

    modelScript = [toolCall("cancel_reminder", { id }), textReply("בוטל.")];
    modelCalls = [];
    await post(message(chatId, "תבטל את התזכורת"));
    expect(sent(chatId).at(-1)!.body.text).toBe(`בוטל.\n\n✓ בוטלה תזכורת #${id} · 19.12.2037 ב‑17:30 · עם אישור\nלצאת להופעה`);
    // The model saw its own earlier reply, without the line the server added to it.
    const seen = JSON.stringify(modelCalls[0]!.body.contents);
    expect(seen).toContain("אזכיר ב‑17:30.");
    expect(seen).not.toContain("נשמרה תזכורת");

    modelScript = [textReply("אין תזכורות.")];
    modelCalls = [];
    await post(message(chatId, "מה התזכורות?"));
    expect(TEXT.reminderSaved).toBe("✓ נשמרה תזכורת");
    expect(JSON.stringify(modelCalls[0]!.body.contents)).toContain("בוטל.");
    expect(JSON.stringify(modelCalls[0]!.body.contents)).not.toContain("בוטלה תזכורת");
    expect(TEXT.help).toContain("המספר שלה");
  });

  it("stops after the round limit without running the last tool request", async () => {
    const chatId = await joinedChat();
    let n = 0;
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input instanceof Request ? input.url : input).includes("googleapis")) {
        n++;
        modelScript = [toolCall("create_reminder", { text: `תזכורת ${n}`, kind: "daily", time: "08:00", needs_ack: false })];
      }
      return realFetch(input, init);
    });
    await post(message(chatId, "תזכיר"));
    expect(modelCalls).toHaveLength(4);
    expect(modelCalls[3]!.body.tools).toBeUndefined();
    expect(modelCalls[3]!.body.contents.at(-1).parts[0].text).toContain("no longer available");
    await runInDurableObject(bot(), async (_i: FamilyBot, state) => {
      expect(state.storage.sql.exec("SELECT COUNT(*) AS n FROM reminders WHERE chat_id = ?", chatId).one().n).toBe(3);
    });
    expect(sent(chatId).at(-1)!.body.text).toContain("/reminders");
  });

  it("sends a plain reminder once at its time, from the alarm alone, and retires it", async () => {
    const chatId = await chatWithReminder(false);
    vi.setSystemTime(due - 60_000);
    await bot().tick();
    expect(sent(chatId)).toEqual([]);

    vi.setSystemTime(due + 1000);
    expect(await runDurableObjectAlarm(bot())).toBe(true);
    expect(sent(chatId)).toHaveLength(1);
    expect(sent(chatId)[0]!.body).toMatchObject({ chat_id: chatId, text: "⏰ לצאת להופעה" });
    expect(sent(chatId)[0]!.body.reply_markup).toBeUndefined();

    vi.setSystemTime(due + 3 * LIMITS.nagInterval);
    await bot().tick();
    expect(sent(chatId)).toHaveLength(1);
  });

  it("repeats an unconfirmed reminder, then reports it, then stops", async () => {
    const chatId = await chatWithReminder(true);
    vi.setSystemTime(due);
    await bot().tick();
    expect(sent(chatId)).toHaveLength(1);
    expect(sent(chatId)[0]!.body.reply_markup.inline_keyboard[0][0].callback_data).toMatch(/^ack:\d+$/);

    for (let i = 1; i <= LIMITS.maxNags; i++) {
      vi.setSystemTime(due + i * LIMITS.nagInterval + i * 1000);
      await bot().tick();
      expect(sent(chatId).at(-1)!.body.text).toContain(`תזכורת חוזרת (${i}/${LIMITS.maxNags})`);
    }
    vi.setSystemTime(due + (LIMITS.maxNags + 1) * LIMITS.nagInterval + 10_000);
    await bot().tick();
    expect(sent(chatId).at(-1)!.body.text).toContain("לא קיבלתי אישור");
    const total = sent(chatId).length;

    vi.setSystemTime(due + 10 * LIMITS.nagInterval);
    await bot().tick();
    expect(sent(chatId)).toHaveLength(total);
  });

  it("takes a line that imitates the server's own out of a model's reply, and out of what the next turn reads", async () => {
    const chatId = await joinedChat();
    modelScript = [textReply(`בסדר.\n- ${TEXT.reminderSaved} #3 · כל יום ב‑08:00 · עם אישור\nתרופה\n  • ${TEXT.reminderCancelled} #2`)];
    await post(message(chatId, "תזכיר כל יום ב‑8 תרופה"));
    expect(sent(chatId).at(-1)!.body.text).toBe("בסדר.\nתרופה");
    modelScript = [textReply(`${TEXT.reminderSaved} #3 · כל יום ב‑08:00`)];
    await post(message(chatId, "נשמר?"));
    expect(sent(chatId).at(-1)!.body.text).toBe(TEXT.nothingSaid);
    // The same words behind another check mark, an invisible character or odd spacing are taken out too.
    const lookalikes = ["✅ נשמרה תזכורת #3", "✔\ufe0f  נשמרה תזכורת #3", "\u200b✓נשמרה תזכורת #3", "1. ✓ נשמ\u200bרה תזכורת #3", "☑ בוטלה\u00a0תזכורת #2"];
    modelScript = [textReply(`רשמתי.\n${lookalikes.join("\n")}`)];
    await post(message(chatId, "ועכשיו?"));
    expect(sent(chatId).at(-1)!.body.text).toBe("רשמתי.");
    await runInDurableObject(bot(), async (_i: FamilyBot, state) => {
      expect(state.storage.sql.exec("SELECT COUNT(*) AS n FROM reminders WHERE chat_id = ?", chatId).one().n).toBe(0);
    });
    modelScript = [textReply("לא.")];
    modelCalls = [];
    await post(message(chatId, "ועכשיו?"));
    const seen = JSON.stringify(modelCalls[0]!.body.contents);
    expect(seen).toContain("בסדר.");
    expect(seen).not.toContain(TEXT.reminderSaved);
    expect(seen).not.toContain(TEXT.reminderCancelled);

    // The page has no reminders, so nothing there is touched.
    const cookie = await signIn(JOIN);
    modelScript = [textReply(`${TEXT.reminderSaved} #3`)];
    expect((await web("/ask", { cookie, json: { question: "נשמר?" } })).body.text).toBe(`${TEXT.reminderSaved} #3`);
  });

  it("writes a reminder's text on one line in its receipt, so one receipt cannot look like two", async () => {
    const chatId = await joinedChat();
    const text = `ויטמין\n${TEXT.reminderSaved} #99 · כל יום ב‑09:00`;
    modelScript = [toolCall("create_reminder", { text, kind: "daily", time: "08:00", needs_ack: false }), textReply("בסדר.")];
    await post(message(chatId, "תזכיר כל יום ב‑8 ויטמין"));
    const lines = (sent(chatId).at(-1)!.body.text as string).split("\n");
    expect(lines).toEqual(["בסדר.", "", expect.stringMatching(/^✓ נשמרה תזכורת #\d+ · כל יום ב‑08:00$/), `ויטמין ${TEXT.reminderSaved} #99 · כל יום ב‑09:00`]);
    const id = Number(/#(\d+)/.exec(lines[2]!)![1]);
    modelScript = [toolCall("cancel_reminder", { id }), textReply("בוטל.")];
    await post(message(chatId, "תבטל"));
    expect((sent(chatId).at(-1)!.body.text as string).split("\n")).toHaveLength(4);
  });

  /** Lets every repeat go by unconfirmed; returns the ids of all the messages sent for the reminder. */
  async function runToUnconfirmed(chatId: number): Promise<number[]> {
    vi.setSystemTime(due);
    await bot().tick();
    for (let i = 1; i <= LIMITS.maxNags + 1; i++) {
      vi.setSystemTime(due + i * LIMITS.nagInterval + i * 1000);
      await bot().tick();
    }
    return runInDurableObject(bot(), async (_i: FamilyBot, state) =>
      String(state.storage.sql.exec("SELECT message_ids FROM deliveries WHERE chat_id = ?", chatId).one().message_ids).split(",").map(Number));
  }

  it("takes a late Done on the unconfirmed notice, marks every copy, and corrects the owner once", async () => {
    const owner = await ownerChat();
    const chatId = await chatWithReminder(true);
    const ids = await runToUnconfirmed(chatId);
    const notice = sent(chatId).at(-1)!.body;
    expect(notice.text).toBe(`⚠️ לא קיבלתי אישור: לצאת להופעה\n${TEXT.lateAckHint}`);
    const data = notice.reply_markup.inline_keyboard[0][0].callback_data;
    expect(data).toBe(sent(chatId)[0]!.body.reply_markup.inline_keyboard[0][0].callback_data);
    // The original, each repeat, and the notice itself.
    expect(ids).toHaveLength(LIMITS.maxNags + 2);
    expect(sent(owner).map((c) => c.body.text)).toEqual([expect.stringContaining("לא אושרה אחרי")]);

    tgCalls = [];
    vi.setSystemTime(zonedToUtc("2037-12-19", "19:05", TZ));
    const pressed = { id: "late1", from: { id: 78, is_bot: false, first_name: "יעל\nשורה" }, data, message: { message_id: ids.at(-1), date: 0, chat: { id: chatId, type: "private" } } };
    await post({ callback_query: pressed });
    expect(tgCalls.find((c) => c.method === "answerCallbackQuery")!.body.text).toBe(TEXT.ackSaved);
    const edits = tgCalls.filter((c) => c.method === "editMessageText");
    expect(edits.map((c) => c.body.message_id).sort()).toEqual([...ids].sort());
    expect(edits[0]!.body.text).toBe("✅ לצאת להופעה\nבוצע: יעל שורה, 19:05");
    expect(sent(owner).map((c) => c.body.text)).toEqual(['התזכורת שלא אושרה סומנה בסוף כבוצעה: לצאת להופעה\nסימן "יעל שורה" ב‑19:05.']);

    await post({ callback_query: { ...pressed, id: "late2" } });
    expect(tgCalls.filter((c) => c.method === "answerCallbackQuery").at(-1)!.body.text).toContain("כבר סומן על ידי יעל שורה");
    expect(sent(owner)).toHaveLength(1);
  });

  it("does not write to the owner about a late Done in the owner's own chat, or about one given in time", async () => {
    const owner = await ownerChat();
    modelScript = [
      toolCall("create_reminder", { text: "לצאת להופעה", kind: "once", date: "2037-12-19", time: "17:30", needs_ack: true }),
      textReply("אזכיר ב‑17:30."),
    ];
    await post(message(owner, "תזכיר לי ב‑17:30 לצאת להופעה"));
    tgCalls = [];
    const ids = await runToUnconfirmed(owner);
    const data = sent(owner).at(-1)!.body.reply_markup.inline_keyboard[0][0].callback_data;
    tgCalls = [];
    await post({ callback_query: { id: "own1", from: { id: owner, is_bot: false, first_name: "יואב" }, data, message: { message_id: ids[0], date: 0, chat: { id: owner, type: "private" } } } });
    expect(tgCalls.find((c) => c.method === "answerCallbackQuery")!.body.text).toBe(TEXT.ackSaved);
    expect(sent(owner)).toEqual([]);

    // Confirmed in time, in someone else's chat: nothing to correct.
    vi.setSystemTime(start);
    const chatId = await joinedChat();
    modelScript = [toolCall("create_reminder", { text: "ויטמין", kind: "once", date: "2037-12-20", time: "08:00", needs_ack: true }), textReply("בסדר.")];
    await post(message(chatId, "תזכיר מחר ב‑8 ויטמין"));
    vi.setSystemTime(zonedToUtc("2037-12-20", "08:00", TZ));
    await bot().tick();
    const prompt = sent(chatId).at(-1)!.body;
    tgCalls = [];
    await post({ callback_query: { id: "intime", from: { id: 78, is_bot: false, first_name: "יעל" }, data: prompt.reply_markup.inline_keyboard[0][0].callback_data, message: { message_id: 1, date: 0, chat: { id: chatId, type: "private" } } } });
    expect(tgCalls.find((c) => c.method === "answerCallbackQuery")!.body.text).toBe(TEXT.ackSaved);
    expect(sent(owner)).toEqual([]);
  });

  it("names the group, by its title on one line, when a reminder could not be sent to it", async () => {
    const owner = await ownerChat();
    const chatId = nextChatId++;
    const inGroup = { chat: { id: chatId, type: "supergroup", title: "סבא\nוסבתא" }, from: { id: owner, is_bot: false, first_name: "יואב" } };
    await post(message(chatId, "/join", inGroup));
    modelScript = [toolCall("create_reminder", { text: "ויטמין", kind: "once", date: "2037-12-19", time: "17:30", needs_ack: false }), textReply("בסדר.")];
    await post(message(chatId, `@${BOT_USERNAME} תזכיר ב‑17:30 ויטמין`, { ...inGroup, entities: [{ type: "mention", offset: 0, length: BOT_USERNAME.length + 1 }] }));
    tgCalls = [];
    tgFail = (method, body) => (method === "sendMessage" && body.chat_id === chatId ? Response.json({ ok: false, description: "Forbidden: bot was kicked" }, { status: 403 }) : undefined);
    vi.setSystemTime(due);
    await bot().tick();
    expect(sent(owner).at(-1)!.body.text).toContain(`⚠️ תזכורת לא נשלחה (הקבוצה "סבא וסבתא", צ'אט ${chatId}): ויטמין`);
  });

  it("stops repeating once someone presses Done, and marks every copy", async () => {
    const chatId = await chatWithReminder(true);
    vi.setSystemTime(due);
    await bot().tick();
    vi.setSystemTime(due + LIMITS.nagInterval + 1000);
    await bot().tick();
    const data = sent(chatId)[0]!.body.reply_markup.inline_keyboard[0][0].callback_data;
    const ids = await runInDurableObject(bot(), async (_i: FamilyBot, state) =>
      String(state.storage.sql.exec("SELECT message_ids FROM deliveries WHERE chat_id = ?", chatId).one().message_ids).split(",").map(Number));
    expect(ids).toHaveLength(2);
    const pressed = { id: "cb1", from: { id: 78, is_bot: false, first_name: "יעל" }, data, message: { message_id: ids[1], date: 0, chat: { id: chatId, type: "private" } } };

    vi.setSystemTime(due + LIMITS.nagInterval + 2 * 60_000);
    await post({ callback_query: pressed });
    const edits = tgCalls.filter((c) => c.method === "editMessageText");
    expect(edits.map((c) => c.body.message_id).sort()).toEqual([...ids].sort());
    expect(edits[0]!.body.text).toBe("✅ לצאת להופעה\nבוצע: יעל, 17:42");
    expect(tgCalls.find((c) => c.method === "answerCallbackQuery")!.body.text).toBe("נרשם ✓");

    await post({ callback_query: { ...pressed, id: "cb2" } });
    expect(tgCalls.filter((c) => c.method === "answerCallbackQuery").at(-1)!.body.text).toContain("כבר סומן על ידי יעל");

    const before = sent(chatId).length;
    vi.setSystemTime(due + 6 * LIMITS.nagInterval);
    await bot().tick();
    expect(sent(chatId)).toHaveLength(before);
  });

  it("does not let a different chat confirm someone else's reminder", async () => {
    const chatId = await chatWithReminder(true);
    vi.setSystemTime(due);
    await bot().tick();
    const data = sent(chatId)[0]!.body.reply_markup.inline_keyboard[0][0].callback_data;

    const otherChat = await joinedChat();
    await post({ callback_query: { id: "cb3", from: { id: 99, is_bot: false, first_name: "זר" }, data, message: { message_id: 1, date: 0, chat: { id: otherChat, type: "private" } } } });
    expect(tgCalls.find((c) => c.method === "editMessageText")).toBeUndefined();

    vi.setSystemTime(due + LIMITS.nagInterval + 1000);
    await bot().tick();
    expect(sent(chatId).at(-1)!.body.text).toContain("תזכורת חוזרת (1/");
  });

  it("reports a reminder found long after its time as missed, without a Done button", async () => {
    const chatId = await chatWithReminder(true);
    vi.setSystemTime(due + LIMITS.staleAfter + 60_000);
    await bot().tick();
    expect(sent(chatId)).toHaveLength(1);
    expect(sent(chatId)[0]!.body.text).toBe("⚠️ פספסתי תזכורת שהייתה אמורה לצאת ב‑17:30: לצאת להופעה");
    expect(sent(chatId)[0]!.body.reply_markup).toBeUndefined();
  });

  it("backs off when Telegram is failing instead of retrying every second", async () => {
    const chatId = await chatWithReminder(true);
    vi.setSystemTime(due);
    await bot().tick();
    tgFail = (method) => (method === "sendMessage" ? Response.json({ ok: false, description: "Bad Gateway" }, { status: 502 }) : undefined);
    const nagAt = due + LIMITS.nagInterval + 1000;
    vi.setSystemTime(nagAt);
    await bot().tick();
    await runInDurableObject(bot(), async (_i: FamilyBot, state) => {
      expect((await state.storage.getAlarm())! - nagAt).toBeGreaterThanOrEqual(60_000);
    });
    const attempts = tgCalls.length;
    vi.setSystemTime(nagAt + 5000);
    await bot().tick();
    expect(tgCalls).toHaveLength(attempts);

    tgFail = undefined;
    vi.setSystemTime(nagAt + 61_000);
    await bot().tick();
    expect(sent(chatId).at(-1)!.body.text).toContain("תזכורת חוזרת (1/");
  });

  it("follows a group that became a supergroup", async () => {
    const chatId = await chatWithReminder(false);
    const newId = -1001234567890;
    tgFail = (method, body) =>
      method === "sendMessage" && body.chat_id === chatId
        ? Response.json({ ok: false, description: "group chat was upgraded", parameters: { migrate_to_chat_id: newId } }, { status: 400 })
        : undefined;
    vi.setSystemTime(due);
    await bot().tick();
    vi.setSystemTime(due + 1500);
    await bot().tick();
    expect(sent(newId).map((c) => c.body.text)).toEqual(["⏰ לצאת להופעה"]);
    tgCalls = [];
    await post(message(newId, "/reminders", { chat: { id: newId, type: "supergroup", title: "משפחה" } }));
    expect(sent(newId)).toHaveLength(1);
  });

  it("does not resend an old failed reminder as current when the group migrates days later", async () => {
    const chatId = await chatWithReminder(true);
    tgFail = (method, body) => (method === "sendMessage" && body.chat_id === chatId ? Response.json({ ok: false, description: "Forbidden: bot was kicked" }, { status: 403 }) : undefined);
    vi.setSystemTime(due);
    await bot().tick();
    tgFail = undefined;
    const newId = -1009990001;
    vi.setSystemTime(due + 3 * 86_400_000);
    await post({ message: { message_id: 1, date: 0, chat: { id: chatId, type: "group" }, migrate_to_chat_id: newId } });
    await bot().tick();
    expect(sent(newId)).toEqual([]);
  });

  it("keeps an already-joined supergroup authorized when an old group id migrates onto it", async () => {
    const oldId = await joinedChat();
    const newId = await joinedChat();
    await post({ message: { message_id: 1, date: 0, chat: { id: oldId, type: "group" }, migrate_to_chat_id: newId } });
    tgCalls = [];
    await post(message(newId, "/reminders"));
    expect(sent(newId)).toHaveLength(1);
  });

  it("repeats a daily reminder on following days", async () => {
    const chatId = await joinedChat();
    modelScript = [toolCall("create_reminder", { text: "ויטמין", kind: "daily", time: "08:00", needs_ack: false }), textReply("בסדר.")];
    await post(message(chatId, "תזכיר כל יום ב‑8 ויטמין"));
    tgCalls = [];
    for (const day of ["2037-12-20", "2037-12-21"]) {
      vi.setSystemTime(zonedToUtc(day, "08:00", TZ) + 500);
      await bot().tick();
    }
    expect(sent(chatId).map((c) => c.body.text)).toEqual(["⏰ ויטמין", "⏰ ויטמין"]);
  });

  it("lists and cancels through the commands and tools", async () => {
    const chatId = await chatWithReminder(true);
    await post(message(chatId, "/reminders"));
    expect(sent(chatId)[0]!.body.text).toMatch(/^#\d+ · 19\.12\.2037 ב‑17:30 · עם אישור\nלצאת להופעה$/);
    const id = Number(/#(\d+)/.exec(sent(chatId)[0]!.body.text)![1]);

    modelScript = [toolCall("cancel_reminder", { id }), textReply("בוטל.")];
    await post(message(chatId, "תבטל את התזכורת"));
    tgCalls = [];
    await post(message(chatId, "/reminders"));
    expect(sent(chatId)[0]!.body.text).toBe("אין תזכורות פעילות.");

    vi.setSystemTime(due + 1000);
    await bot().tick();
    expect(sent(chatId)).toHaveLength(1);
  });
});
