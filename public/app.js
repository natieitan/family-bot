// The browser page: sign in with a code, ask questions, and (for the owner) manage documents.
// Everything shown is set through textContent, so nothing from the server or a document is run as HTML.

const app = document.getElementById("app");
const state = { me: null, view: "chat", messages: [], draft: "", chat: null, admin: null, error: "" };

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (value === true) node.setAttribute(key, "");
    else if (value !== false && value != null) node.setAttribute(key, value);
  }
  node.append(...children.filter((c) => c != null));
  return node;
}

// A request that never reached the server (no connection, the server down) comes back as status 0
// instead of throwing, so every caller has something to show and no button stays stuck.
async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, { credentials: "same-origin", ...options });
  } catch {
    return { ok: false, status: 0, body: {} };
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    // an empty or non-JSON reply is handled by the status below
  }
  return { ok: res.ok, status: res.status, body: body ?? {} };
}

const postJson = (path, data, method = "POST") =>
  api(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(data) });

/** Text with web addresses turned into links, built from nodes. */
function linked(text) {
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"]+/g)) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push(el("a", { href: match[0], target: "_blank", rel: "noopener noreferrer", text: match[0] }));
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

// --- sign in -------------------------------------------------------------------

/** The invite link carries the code after "#", which browsers never send to a server. */
function codeFromLink() {
  const match = /[#&]c=([A-Za-z0-9_-]{8,64})/.exec(location.hash);
  if (match) history.replaceState(null, "", location.pathname);
  return match ? match[1] : "";
}

const NO_CONNECTION = "לא הצלחנו להתחבר. כדאי לבדוק שיש אינטרנט ולנסות שוב.";

/** A short message over the page that goes away by itself. */
function flash(text) {
  document.querySelector(".flash")?.remove();
  const note = el("div", { class: "flash", role: "status", text });
  document.body.append(note);
  setTimeout(() => note.remove(), 5000);
}

function renderOffline() {
  app.replaceChildren(
    el(
      "div",
      { class: "center" },
      el("h1", { text: "העוזר המשפחתי" }),
      el("p", { text: NO_CONNECTION }),
      el("button", { class: "primary", type: "button", text: "לנסות שוב", onclick: () => start() }),
    ),
  );
}

function renderLogin(code, kept = {}) {
  const name = el("input", { type: "text", autocomplete: "given-name", maxlength: "40", required: true, value: kept.name ?? "" });
  const codeInput = el("input", { type: "password", autocomplete: "off", autocapitalize: "none", autocorrect: "off", spellcheck: "false", dir: "ltr", value: code, required: true });
  // The code is hidden like a password; the eye shows it, to check what was typed.
  const eye = el("button", {
    class: "quiet eye", type: "button", text: "הצגה",
    onclick: () => {
      const show = codeInput.type === "password";
      codeInput.type = show ? "text" : "password";
      eye.textContent = show ? "הסתרה" : "הצגה";
    },
  });
  const error = el("div", { class: "error", hidden: !kept.error, text: kept.error ?? "" });
  const submit = el("button", { class: "primary", type: "submit", text: "כניסה" });
  const form = el(
    "form",
    {
      class: "center",
      onsubmit: async (event) => {
        event.preventDefault();
        submit.disabled = true;
        const res = await postJson("/login", { code: codeInput.value.trim(), name: name.value.trim() });
        submit.disabled = false;
        if (!res.ok) {
          // A code that came inside a link cannot be corrected by hand: open the field and say what to do.
          if (code && res.status === 401) {
            return renderLogin("", { name: name.value, error: "הקישור הזה כבר לא עובד. אפשר לבקש קישור חדש ממי ששלח אותו, או להקליד כאן את הקוד." });
          }
          error.hidden = false;
          error.textContent = res.status === 0 ? NO_CONNECTION : res.body.error || "הכניסה נכשלה. אפשר לנסות שוב.";
          return;
        }
        // Whoever signs in starts clean: the person before them on this device may be someone else.
        forgetPerson();
        await start();
      },
    },
    el("h1", { text: "העוזר המשפחתי" }),
    el("p", { text: "עונה על שאלות מתוך המסמכים של המשפחה." }),
    el("label", {}, "איך קוראים לך?", name),
    code ? null : el("label", {}, "קוד כניסה", el("span", { class: "reveal" }, codeInput, eye)),
    error,
    submit,
  );
  app.replaceChildren(form);
  if (kept.name && !code) codeInput.focus();
  else name.focus();
}

// --- chat ----------------------------------------------------------------------

// How many questions one person may have in the air at once.
const MAX_WAITING = 3;

// Draws one message into its own element. Later changes (the seconds counter, the answer arriving)
// repaint only that element, so whatever is being typed below is never disturbed.
function paint(m) {
  m.node ??= el("div");
  m.node.className = `msg ${m.who}${m.failed ? " failed" : ""}${m.wait ? " wait" : ""}`;
  m.node.replaceChildren(...(m.wait ? [m.text] : linked(m.text)));
  // A failed answer offers its question again, so nobody has to type it twice.
  if (m.failed && m.q) {
    m.node.append(el("button", { class: "again", type: "button", text: "לשאול שוב", onclick: () => {
      if (!ask(m.q)) return flash("רגע, יש שאלות שעוד מחכות לתשובה.");
      // Asked again: the old bubble keeps its text and loses the button.
      m.q = undefined;
      paint(m);
      saveChat();
    } }));
  }
  // The conversation is kept for days: every message says when it was written.
  if (!m.wait && m.at) m.node.append(el("time", { class: "at", text: when(m.at) }));
  return m.node;
}

/** "14:05" for today, "18.12 14:05" for another day. */
function when(at) {
  const d = new Date(at);
  const two = (n) => String(n).padStart(2, "0");
  const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString() ? time : `${d.getDate()}.${d.getMonth() + 1} ${time}`;
}

// The conversation is kept in this browser so that a refresh does not empty the screen.
// It stays on the device: cleared on sign-out and on a new sign-in, and dropped after a week,
// which is how long the server keeps it too. Storage may be unavailable (private window); then
// the page simply works as before.
const KEPT = { key: "fb_chat", messages: 60, ms: 7 * 24 * 60 * 60 * 1000 };

function saveChat() {
  try {
    const rows = state.messages
      .slice(-KEPT.messages)
      .map((m) => (m.wait
        ? { who: "bot", text: "התשובה לא הגיעה כי הדף נטען מחדש.", failed: true, at: m.at, q: m.q }
        : { who: m.who, text: m.text, failed: m.failed === true, at: m.at, q: m.failed ? m.q : undefined }));
    localStorage.setItem(KEPT.key, JSON.stringify(rows));
  } catch {
    // nothing kept; not an error
  }
}

function loadChat() {
  try {
    const rows = JSON.parse(localStorage.getItem(KEPT.key) || "[]");
    const since = Date.now() - KEPT.ms;
    const kept = Array.isArray(rows)
      ? rows
          .filter((m) => m && (m.who === "me" || m.who === "bot") && typeof m.text === "string" && m.at > since)
          .map((m) => ({
            who: m.who, text: m.text.slice(0, 8000), failed: m.failed === true, at: m.at,
            q: m.failed === true && typeof m.q === "string" ? m.q.slice(0, 2000) : undefined,
          }))
      : [];
    // What is too old leaves the device, not only the screen.
    if (kept.length) localStorage.setItem(KEPT.key, JSON.stringify(kept));
    else localStorage.removeItem(KEPT.key);
    return kept;
  } catch {
    return [];
  }
}

/** Signing out or in: nothing of the previous person stays on the screen or in memory. */
function forgetPerson() {
  forgetChat();
  state.draft = "";
  state.view = "chat";
  state.admin = null;
  drafts.clear();
}

function forgetChat() {
  state.messages = [];
  try {
    localStorage.removeItem(KEPT.key);
  } catch {
    // nothing to remove
  }
}

// Signing out in one tab empties the others too, so none of them can write the conversation back.
window.addEventListener("storage", (event) => {
  if (event.key === KEPT.key && event.newValue === null && state.messages.length) {
    state.messages = [];
    if (state.me && state.view === "chat") renderChat();
  }
});

function waitingCount() {
  return state.messages.filter((m) => m.wait).length;
}

function renderChat() {
  const log = el("div", { class: "log" });
  if (!state.messages.length) {
    log.append(
      el(
        "div",
        { class: "empty" },
        el("b", { text: state.me.documents ? `שלום ${state.me.name}` : state.me.role === "admin" ? "עוד לא הועלה מסמך" : "עוד אין כאן מה לשאול" }),
        state.me.documents
          ? "כותבים שאלה למטה, כמו בהודעה. למשל: מתי אוספים היום?\nהתשובה מגיעה תוך כמה שניות עד דקה.\nאין כאן תזכורות: העוזר עונה רק כששואלים אותו."
          : state.me.role === "admin" ? "עוברים ל״ניהול״ ומעלים קובץ טקסט או מדביקים טקסט." : "כשמי ששלח לכם את הקישור יוסיף מידע, אפשר יהיה לשאול.",
      ),
    );
  }
  for (const m of state.messages) log.append(paint(m));

  const input = el("textarea", { rows: "1", maxlength: "2000", placeholder: "לשאול משהו…", "aria-label": "שאלה" });
  input.value = state.draft;
  const send = el("button", { class: "primary", type: "submit", text: "שליחה" });
  input.addEventListener("input", () => { state.draft = input.value; });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  const form = el(
    "form",
    {
      class: "composer",
      onsubmit: (event) => {
        event.preventDefault();
        if (ask(input.value)) {
          input.value = "";
          state.draft = "";
        }
        input.focus();
      },
    },
    input,
    send,
  );
  state.chat = { log, send };
  send.disabled = waitingCount() >= MAX_WAITING;
  app.replaceChildren(header(), log, form);
  log.scrollTop = log.scrollHeight;
  input.focus();
}

// Sends one question. Returns false when it was not sent, so the text stays in the box.
// Several questions may be waiting at once; each answer lands under its own question.
function ask(text) {
  const question = text.trim();
  if (!question || waitingCount() >= MAX_WAITING) return false;
  const mine = { who: "me", text: question, at: Date.now() };
  const answer = { who: "bot", text: "חושב…", wait: true, at: Date.now(), q: question };
  const { log, send } = state.chat;
  log.querySelector(".empty")?.remove();
  state.messages.push(mine);
  log.append(paint(mine));
  // The answer goes right after its question even when an earlier one is still waiting.
  state.messages.push(answer);
  log.append(paint(answer));
  log.scrollTop = log.scrollHeight;
  send.disabled = waitingCount() >= MAX_WAITING;
  saveChat();
  deliver(question, answer);
  return true;
}

async function deliver(question, answer) {
  // Answers take from a few seconds to a minute: show that it is still working.
  const started = Date.now();
  const timer = setInterval(() => {
    answer.text = `חושב… ${Math.round((Date.now() - started) / 1000)} שניות`;
    paint(answer);
  }, 5000);

  const res = await postJson("/ask", { question });
  clearInterval(timer);
  const body = res.body;
  const text = typeof body.text === "string" && body.text.trim() ? body.text : "";
  answer.wait = false;
  answer.failed = !res.ok || body.ok === false || !text;
  answer.at = Date.now();
  answer.text =
    res.status === 401 ? "צריך להיכנס שוב."
    : res.status === 0 ? "התשובה לא הגיעה. כדאי לבדוק שיש אינטרנט."
    : text || "משהו השתבש אצלי. אפשר לשאול שוב בעוד רגע.";
  if (res.status === 401) answer.q = undefined;
  // Keep the view where the reader is unless they were already at the bottom.
  const log = state.chat?.log;
  const atBottom = log ? log.scrollHeight - log.scrollTop - log.clientHeight < 80 : false;
  paint(answer);
  // After a sign-out the answer belongs to a conversation that was cleared: do not bring it back.
  // A refused session (revoked by the owner, expired, code changed) takes the kept conversation with it.
  if (res.status === 401) {
    forgetChat();
    // Once: later refusals of other waiting questions must not redraw the sign-in form mid-typing.
    if (state.me) {
      state.me = null;
      start();
    }
    return;
  }
  if (state.messages.includes(answer)) saveChat();
  if (log && atBottom) log.scrollTop = log.scrollHeight;
  if (state.chat) state.chat.send.disabled = waitingCount() >= MAX_WAITING;
}

// --- shared header -------------------------------------------------------------

function header() {
  const tab = (view, label) =>
    el("button", { type: "button", "aria-pressed": String(state.view === view), text: label, onclick: () => show(view) });
  return el(
    "header",
    { class: "bar" },
    el("h1", { text: "העוזר המשפחתי" }),
    state.me.role === "admin" ? el("div", { class: "tabs" }, tab("chat", "שאלות"), tab("admin", "ניהול")) : el("span", { class: "who", text: state.me.name }),
    el("button", {
      class: "quiet", type: "button", text: "יציאה",
      onclick: async () => {
        const res = await postJson("/logout", {});
        // Signed out only when the server said so (or the session was already dead): otherwise the
        // next person to open the page on this device would still be signed in as this one.
        if (!res.ok && res.status !== 401) return flash("היציאה לא הושלמה: אין חיבור. נסו שוב.");
        forgetPerson();
        state.me = null;
        renderLogin("");
      },
    }),
  );
}

function show(view) {
  state.view = view;
  clearTimeout(pollTimer);
  if (view === "admin") loadAdmin();
  else renderChat();
}

// --- the owner's screen ----------------------------------------------------------

let pollTimer = 0;
const drafts = new Map();

async function loadAdmin() {
  const res = await api("/admin/state");
  if (res.status === 401 || res.status === 403) return start();
  if (!res.ok) {
    flash(NO_CONNECTION);
    state.view = "chat";
    return renderChat();
  }
  state.admin = res.body;
  if (state.view !== "admin") return;
  renderAdmin();
  // While a document is being processed, keep looking until it is ready.
  if (state.admin.documents.some((d) => d.status === "processing")) pollTimer = setTimeout(loadAdmin, 6000);
}

const STATUS = { processing: "בעיבוד…", ready: "מוכן", failed: "נכשל" };

function documentCard(doc) {
  const title = el("input", { type: "text", value: doc.title, maxlength: "80", "aria-label": "שם המסמך", class: "grow" });
  const card = el(
    "div",
    { class: "card" },
    el("div", { class: "row" }, title, el("span", { class: `chip ${doc.status}`, text: STATUS[doc.status] })),
    // The file name is isolated so a Latin extension does not scramble the Hebrew line around it.
    el("div", { class: "meta" }, el("bdi", { text: doc.sourceName }), doc.chars ? ` · ${doc.chars.toLocaleString("he")} תווים` : ""),
  );
  if (doc.status === "processing") {
    card.append(el("div", { class: "meta", text: doc.error || "הופך את הקובץ לדף עובדות. זה לוקח עד כמה דקות; אפשר להשאיר את העמוד פתוח." }));
  }
  if (doc.status === "failed") card.append(el("div", { class: "error", text: doc.error || "העיבוד נכשל." }));

  if (doc.status === "ready") {
    if (!doc.engine) card.append(el("div", { class: "meta", text: "קובץ טקסט: נטען כמו שנכתב, בלי שכתוב." }));
    else if (doc.review === "") card.append(el("div", { class: "review clean", text: "✓ נבדק מול המקור, לא נמצאו הבדלים." }));
    else if (doc.review === null) card.append(el("div", { class: "review", text: "הדף לא נבדק מול המקור (המודלים לא היו זמינים). כדאי לעבור עליו." }));
    else card.append(el("div", { class: "review", text: `הערות מהבדיקה מול המקור. כדאי לתקן בדף למטה:\n${doc.review}` }));

    const sheet = el("textarea", { class: "sheet", "aria-label": "דף העובדות" });
    sheet.value = drafts.get(doc.id) ?? doc.sheet;
    sheet.addEventListener("input", () => drafts.set(doc.id, sheet.value));
    const active = el("input", { type: "checkbox", checked: doc.active });
    card.append(
      el("div", { class: "meta", text: "זה מה שהבוט קורא. אפשר לתקן כאן ישירות." }),
      sheet,
      el(
        "div",
        { class: "row" },
        el("label", { class: "check" }, active, "הבוט משתמש במסמך"),
        el("span", { class: "grow" }),
        el("button", {
          class: "primary", type: "button", text: "שמירה",
          onclick: async (event) => {
            event.target.disabled = true;
            const res = await postJson(`/admin/documents/${doc.id}`, { title: title.value, sheet: sheet.value, active: active.checked }, "PUT");
            if (res.ok) drafts.delete(doc.id);
            else alert("השמירה נכשלה. הדף ריק, ארוך מדי, או שכל המסמכים הפעילים יחד ארוכים מדי.");
            loadAdmin();
          },
        }),
      ),
    );
  }
  card.append(
    el("div", { class: "row" }, el("span", { class: "grow" }), el("button", {
      class: "danger", type: "button", text: "מחיקה",
      onclick: async () => {
        if (!confirm(`למחוק את "${doc.title}"?`)) return;
        await api(`/admin/documents/${doc.id}`, { method: "DELETE" });
        drafts.delete(doc.id);
        loadAdmin();
      },
    })),
  );
  return card;
}

function renderAdmin() {
  const a = state.admin;
  const file = el("input", { type: "file", accept: a.engines.pdf ? ".pdf,.txt,.md,application/pdf,text/plain,text/markdown" : ".txt,.md,text/plain,text/markdown", hidden: true });
  const uploadError = el("div", { class: "error", hidden: true });
  const upload = el("button", { class: "primary", type: "button", text: a.engines.pdf ? "העלאת מסמך" : "העלאת קובץ טקסט", onclick: () => file.click() });
  file.addEventListener("change", async () => {
    const chosen = file.files[0];
    if (!chosen) return;
    uploadError.hidden = true;
    if (chosen.size > a.limits.uploadBytes) {
      uploadError.hidden = false;
      uploadError.textContent = "הקובץ גדול מדי (עד 10MB).";
      return;
    }
    upload.disabled = true;
    upload.textContent = "מעלה…";
    const res = await api("/admin/documents", {
      method: "POST",
      headers: { "content-type": chosen.type || "application/octet-stream", "x-file-name": encodeURIComponent(chosen.name) },
      body: chosen,
    });
    if (!res.ok) {
      uploadError.hidden = false;
      uploadError.textContent = res.body.error || "ההעלאה נכשלה.";
    }
    loadAdmin();
  });

  const pasteTitle = el("input", { type: "text", maxlength: "80", placeholder: "שם המסמך", "aria-label": "שם המסמך" });
  const pasteText = el("textarea", { class: "sheet", placeholder: "כותבים או מדביקים כאן את העובדות. שורה לכל עובדה עובדת הכי טוב.", "aria-label": "טקסט המסמך" });
  const paste = el(
    "div",
    { class: "card", hidden: true },
    pasteTitle,
    pasteText,
    el("div", { class: "row" }, el("span", { class: "grow" }), el("button", {
      class: "primary", type: "button", text: "שמירה",
      onclick: async (event) => {
        event.target.disabled = true;
        const res = await postJson("/admin/texts", { title: pasteTitle.value, text: pasteText.value });
        if (!res.ok) {
          event.target.disabled = false;
          uploadError.hidden = false;
          uploadError.textContent = res.body.error || "השמירה נכשלה.";
          return;
        }
        loadAdmin();
      },
    })),
  );
  const pasteButton = el("button", { type: "button", text: "כתיבה או הדבקה של טקסט", onclick: () => { paste.hidden = !paste.hidden; if (!paste.hidden) pasteTitle.focus(); } });

  const documents = el(
    "section",
    {},
    el("h2", { text: "מסמכים" }),
    el("p", { class: "hint", text: a.engines.pdf
      ? "הכי אמין: לכתוב או להדביק טקסט, או להעלות קובץ טקסט; הם נטענים כמו שהם. קובץ PDF הופך לדף עובדות ונבדק מול המקור, וכדאי לעבור עליו. הבוט עונה רק לפי מסמכים מוכנים ומסומנים."
      : "כותבים או מדביקים טקסט, או מעלים קובץ טקסט; הם נטענים כמו שהם. PDF לא נתמך כרגע: מעתיקים ממנו את הטקסט ומדביקים כאן. הבוט עונה רק לפי מסמכים מוכנים ומסומנים." }),
    el("div", { class: "row" }, upload, pasteButton, file),
    uploadError,
    paste,
    ...(a.documents.length ? a.documents.map(documentCard) : [el("p", { class: "hint", text: "עוד אין מסמכים." })]),
  );

  const revoke = (kind, id, label) =>
    el("button", {
      class: "danger", type: "button", text: "ניתוק",
      onclick: async () => {
        if (!confirm(`לנתק את ${label}?`)) return;
        await postJson("/admin/revoke", { kind, id });
        loadAdmin();
      },
    });
  const people = el(
    "section",
    {},
    el("h2", { text: "מי מחובר" }),
    el(
      "ul",
      { class: "plain" },
      ...a.sessions.map((s) =>
        el("li", {}, el("span", { text: `דפדפן: ${s.name}${s.role === "admin" ? " (ניהול)" : ""}` }), s.self ? el("span", { class: "meta", text: "הדפדפן הזה" }) : revoke("session", s.id, s.name)),
      ),
      ...a.chats.map((c) =>
        el(
          "li",
          {},
          el("span", { text: `טלגרם: ${c.kind === "private" ? "צ'אט פרטי" : `קבוצה ${c.title ?? ""}`}${c.owner ? " (בעלים)" : ""}` }),
          c.owner ? null : revoke("chat", c.id, "הצ'אט"),
        ),
      ),
    ),
  );

  const engines = el(
    "section",
    {},
    el("h2", { text: "מודלים" }),
    el("p", { class: "hint", text: a.engines.answer.length ? "לפי סדר הניסיון:" : "לא הוגדר מפתח למודל, ולכן הבוט לא יכול לענות." }),
    el("div", { class: "meta ltr", text: a.engines.answer.join("  →  ") }),
    el("p", { class: "hint", text: a.telegram ? "טלגרם מחובר." : "טלגרם לא מחובר: העמוד עובד, תזכורות לא." }),
  );

  const events = el(
    "section",
    {},
    el("h2", { text: "מה קרה לאחרונה" }),
    a.events.length
      ? el("ul", { class: "plain events" }, ...a.events.map((e) =>
          el("li", {}, el("span", { text: e.text }), el("time", { class: "meta", text: new Date(e.at).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" }) }))))
      : el("p", { class: "hint", text: "אין אירועים." }),
  );

  app.replaceChildren(header(), el("div", { class: "admin" }, documents, people, events, engines));
}

// --- start ---------------------------------------------------------------------

async function start() {
  const code = codeFromLink();
  const res = await api("/me");
  if (!res.ok) {
    // Not signed in any more: nothing of the old conversation stays on the device.
    // A failed connection is not that, so being offline does not erase anything.
    if (res.status === 401) forgetChat();
    else if (res.status === 0) return renderOffline();
    return renderLogin(code);
  }
  state.me = res.body;
  if (!state.messages.length) state.messages = loadChat();
  show(state.view === "admin" && state.me.role === "admin" ? "admin" : "chat");
}

start();
