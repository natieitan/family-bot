// Worker entry. Three doors into the same bot object:
//   /telegram/webhook  Telegram's calls, authenticated by a shared secret header
//   /api/*             the browser page, authenticated by a session cookie
//   everything else    the static page itself (public/), served by the platform

import type { Env, FamilyBot } from "./bot";
import type { TgUpdate } from "./telegram";
import { log, secretsEqual } from "./util";

export { FamilyBot } from "./bot";

const MAX_WEBHOOK_BYTES = 256 * 1024;
const MAX_JSON_BYTES = 256 * 1024;
/** A whole document as JSON: Hebrew takes two bytes a character, so the byte limit is well above the character limit. */
const MAX_TEXT_JSON_BYTES = 1024 * 1024;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** Telegram re-sends an update it considers unanswered, so reply before its patience runs out. */
const RESPOND_WITHIN_MS = 25_000;
// The __Host- prefix makes browsers refuse this cookie from any other site, including sibling workers.dev addresses.
const COOKIE = "__Host-fb_session";
const COOKIE_MAX_AGE = 90 * 24 * 3600;

function bot(env: Env): DurableObjectStub<FamilyBot> {
  return env.BOT.get(env.BOT.idFromName("family"));
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers },
  });
}

function sessionToken(request: Request): string {
  const cookie = request.headers.get("cookie") ?? "";
  const match = new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})(?:;|$)`).exec(cookie);
  return match?.[1] ?? "";
}

function sessionCookie(token: string, maxAge: number): string {
  // HttpOnly: page scripts cannot read it. SameSite=Strict: other sites cannot make the browser send it.
  return `${COOKIE}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
}

async function readJson(request: Request, limit = MAX_JSON_BYTES): Promise<Record<string, unknown> | null> {
  if (Number(request.headers.get("content-length") ?? 0) > limit) return null;
  const raw = await request.text();
  if (raw.length > limit) return null;
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function telegramWebhook(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
  // Only Telegram knows this value; it was handed over when the webhook was registered.
  const given = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
  if (!env.TELEGRAM_WEBHOOK_SECRET || !(await secretsEqual(given, env.TELEGRAM_WEBHOOK_SECRET))) {
    return new Response("forbidden", { status: 403 });
  }
  if (Number(request.headers.get("content-length") ?? 0) > MAX_WEBHOOK_BYTES) return new Response("too large", { status: 413 });
  const raw = await request.text();
  if (raw.length > MAX_WEBHOOK_BYTES) return new Response("too large", { status: 413 });
  let update: TgUpdate;
  try {
    update = JSON.parse(raw) as TgUpdate;
  } catch {
    return new Response("bad request", { status: 400 });
  }
  // Always answer 200: the update id is recorded on arrival, so a retry would be ignored anyway.
  const work = bot(env)
    .handleUpdate(update)
    .catch((err: unknown) => log("webhook_failed", { error: String(err) }));
  ctx.waitUntil(work);
  await Promise.race([work, new Promise((resolve) => setTimeout(resolve, RESPOND_WITHIN_MS))]);
  return new Response("ok");
}

async function api(request: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname.slice("/api".length);
  const method = request.method;
  // Anything that changes state must come from our own page: a cross-site form or script cannot set this Origin.
  if (method !== "GET" && request.headers.get("origin") !== url.origin) return json({ error: "forbidden" }, 403);
  const stub = bot(env);
  const token = sessionToken(request);

  if (path === "/login" && method === "POST") {
    const body = await readJson(request);
    const code = typeof body?.code === "string" ? body.code.slice(0, 200) : "";
    const name = typeof body?.name === "string" ? body.name : "";
    const client = request.headers.get("cf-connecting-ip") ?? "unknown";
    const session = await stub.webLogin(code.trim(), name, client);
    if ("error" in session) {
      if (session.error === "setup") return json({ error: `העוזר עוד לא מוכן. מי ששלח לכם את הקישור צריך לסיים להגדיר אותו. (למי שמגדיר: ${session.detail}; הסודות מוגדרים ב‑Cloudflare.)` }, 503);
      if (session.error === "limited") return json({ error: "היו יותר מדי ניסיונות עם קוד שגוי. אפשר לנסות שוב בעוד שעה, או לעבור מהוויי‑פיי לגלישה בטלפון (או להפך)." }, 429);
      return json({ error: "הקוד לא נכון. אפשר ללחוץ על ״הצגה״ ולבדוק מה הוקלד." }, 401);
    }
    return json({ name: session.name, role: session.role }, 200, { "set-cookie": sessionCookie(session.token, COOKIE_MAX_AGE) });
  }
  if (path === "/logout" && method === "POST") {
    await stub.webLogout(token);
    return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0) });
  }
  if (path === "/me" && method === "GET") {
    const state = await stub.webState(token);
    return state ? json(state) : json({ error: "signed out" }, 401);
  }
  if (path === "/documents" && method === "GET") {
    const docs = await stub.webDocuments(token);
    if (docs === null) return json({ error: "signed out" }, 401);
    return docs === "off" ? json({ error: "off" }, 403) : json({ documents: docs });
  }
  if (path === "/ask" && method === "POST") {
    const body = await readJson(request);
    const question = typeof body?.question === "string" ? body.question : "";
    const result = await stub.webAsk(token, question);
    return result ? json(result) : json({ error: "signed out" }, 401);
  }

  // --- the owner's part ---
  if (path === "/admin/state" && method === "GET") {
    const state = await stub.adminState(token);
    return state ? json(state) : json({ error: "forbidden" }, 403);
  }
  if (path === "/admin/documents" && method === "POST") {
    if (Number(request.headers.get("content-length") ?? 0) > MAX_UPLOAD_BYTES) return json({ error: "הקובץ גדול מדי (עד 10MB)." }, 413);
    // Checked before the body is read, so a stranger cannot make us buffer ten megabytes.
    if (!(await stub.adminState(token))) return json({ error: "forbidden" }, 403);
    let name = "document";
    try {
      name = decodeURIComponent(request.headers.get("x-file-name") ?? "document");
    } catch {
      // keep the default name
    }
    const data = await request.arrayBuffer();
    if (data.byteLength > MAX_UPLOAD_BYTES) return json({ error: "הקובץ גדול מדי (עד 10MB)." }, 413);
    const result = await stub.adminUpload(token, name, (request.headers.get("content-type") ?? "").split(";")[0]!.trim(), data);
    return json(result, result.ok ? 200 : 400);
  }
  if (path === "/admin/texts" && method === "POST") {
    if (!(await stub.adminState(token))) return json({ error: "forbidden" }, 403);
    const body = await readJson(request, MAX_TEXT_JSON_BYTES);
    if (!body || typeof body.text !== "string") return json({ error: "הטקסט ארוך מדי. אפשר לפצל אותו לשני מסמכים." }, 400);
    const result = await stub.adminAddText(token, typeof body.title === "string" ? body.title : "", body.text);
    return json(result, result.ok ? 200 : result.error === "forbidden" ? 403 : 400);
  }
  const doc = /^\/admin\/documents\/(\d+)$/.exec(path);
  if (doc && method === "PUT") {
    if (!(await stub.adminState(token))) return json({ error: "forbidden" }, 403);
    const body = await readJson(request, MAX_TEXT_JSON_BYTES);
    if (!body) return json({ error: "לא נשמר: הדף ארוך מדי." }, 400);
    const problem = await stub.adminSaveDocument(token, Number(doc[1]), {
      title: typeof body.title === "string" ? body.title : undefined,
      sheet: typeof body.sheet === "string" ? body.sheet : undefined,
      active: typeof body.active === "boolean" ? body.active : undefined,
    });
    return problem === null ? json({ ok: true }) : json({ ok: false, error: problem }, problem === "forbidden" ? 403 : 400);
  }
  if (doc && method === "DELETE") {
    const ok = await stub.adminDeleteDocument(token, Number(doc[1]));
    return json({ ok }, ok ? 200 : 400);
  }
  if (path === "/admin/settings" && method === "POST") {
    const body = await readJson(request);
    if (typeof body?.carersRead !== "boolean") return json({ error: "bad request" }, 400);
    return (await stub.adminSetCarersRead(token, body.carersRead)) ? json({ ok: true }) : json({ error: "forbidden" }, 403);
  }
  if (path === "/admin/revoke" && method === "POST") {
    const body = await readJson(request);
    const kind = body?.kind === "chat" || body?.kind === "session" ? body.kind : null;
    if (!kind || !Number.isInteger(body?.id)) return json({ error: "bad request" }, 400);
    const ok = await stub.adminRevoke(token, kind, body!.id as number);
    return json({ ok }, ok ? 200 : 400);
  }
  return json({ error: "not found" }, 404);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/telegram/webhook") return telegramWebhook(request, env, ctx);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await api(request, env, url);
      } catch (err) {
        log("api_failed", { path: url.pathname, error: String(err) });
        return json({ error: "משהו השתבש. נסו שוב." }, 500);
      }
    }
    return new Response("not found", { status: 404 });
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(bot(env).tick());
  },
} satisfies ExportedHandler<Env>;
