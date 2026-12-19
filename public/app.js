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

/**
 * Text with web addresses turned into links and phone numbers into tap-to-call, built from nodes.
 * Punctuation that ends a sentence stays outside the link, and a closing bracket belongs to the
 * address only when the address opened one.
 */
// In order: a web address; a dial code with * or # (kept whole, never dialled from here); a range
// of two clock times written with spaces around the dash; a phone number.
const LINKABLE = /https?:\/\/[^\s<>"]+|(?<![\w*#])[*#][\d*#]{2,}|(?<![\w*#])\d[\d*]*#(?![\w*#])|(?<![\d:])\d{1,2}:\d{2} [-–] \d{1,2}:\d{2}(?![\d:])|(?<![\d*#])(?<!\d-)0\d{1,2}[- ]?\d{3}[- ]?\d{4}(?![\d-])/g;

function linked(text) {
  // Direction marks have no business in an answer and can make an address read backwards.
  text = text.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "");
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(LINKABLE)) {
    let found = match[0];
    const isUrl = found.startsWith("http");
    // A dial code or a spaced range is not a link: it is only kept in its written order.
    if (!isUrl && !/^0\d{1,2}[- ]?\d{3}[- ]?\d{4}$/.test(found)) {
      if (match.index > last) parts.push(text.slice(last, match.index));
      parts.push(el("bdi", { dir: "ltr", text: found }));
      last = match.index + found.length;
      continue;
    }
    if (isUrl) {
      for (;;) {
        const lastChar = found.at(-1);
        if (".,;:!?'\"״׳".includes(lastChar)) found = found.slice(0, -1);
        else if (lastChar === ")" && !found.includes("(")) found = found.slice(0, -1);
        else if (lastChar === "]" && !found.includes("[")) found = found.slice(0, -1);
        else break;
      }
    }
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push(isUrl
      ? el("a", { href: found, target: "_blank", rel: "noopener noreferrer", text: found })
      : el("a", { class: "tel", href: `tel:${found.replace(/[- ]/g, "")}`, text: found }));
    last = match.index + found.length;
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
  const name = el("input", { type: "text", autocomplete: "given-name", maxlength: "40", required: true, value: kept.name ?? "", placeholder: "למשל: סבתא רותי" });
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
    code ? null : el("p", { class: "hint", text: "את הקוד מקבלים ממי שהזמין אתכם." }),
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
  // The documents changed after this answer was given: it may no longer be true.
  if (m.who === "bot" && !m.wait && !m.failed && m.sat && state.me?.docsChangedAt > m.sat) {
    m.node.append(el("div", { class: "stale", text: "המסמכים עודכנו אחרי התשובה הזו. כדאי לשאול שוב." }));
  }
  // The conversation is kept for days: every message says when it was written.
  if (!m.wait && m.at) m.node.append(el("time", { class: "at", text: when(m.at) }));
  // The owner is also told which model answered.
  if (!m.wait && m.by) m.node.append(el("div", { class: "by", text: m.by }));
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

/** Each message carries an id from the moment it is created, so every tab knows it as the same one. */
const rowKey = (m) => m.id ?? `${m.at}|${m.who}`;
const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

function saveChat() {
  try {
    const mine = state.messages.map((m) => (m.wait
      ? { id: m.id, who: "bot", text: "התשובה לא הגיעה כי הדף נטען מחדש.", failed: true, at: m.at, q: m.q }
      : { id: m.id, who: m.who, text: m.text, failed: m.failed === true, at: m.at, sat: m.sat, by: m.by, q: m.failed ? m.q : undefined }));
    // Another tab of the same person may have written since: keep its messages too.
    const seen = new Set(state.messages.map(rowKey));
    const others = storedRows().filter((m) => !seen.has(rowKey(m)));
    const rows = [...others, ...mine].sort((a, b) => a.at - b.at).slice(-KEPT.messages);
    localStorage.setItem(KEPT.key, JSON.stringify(rows));
  } catch {
    // nothing kept; not an error
  }
}

/** What is in storage, checked: only the two senders, only text, nothing older than the limit. */
function storedRows() {
  const rows = JSON.parse(localStorage.getItem(KEPT.key) || "[]");
  const since = Date.now() - KEPT.ms;
  return Array.isArray(rows)
    ? rows
        .filter((m) => m && (m.who === "me" || m.who === "bot") && typeof m.text === "string" && typeof m.at === "number" && m.at > since)
        .map((m) => ({
          id: typeof m.id === "string" ? m.id.slice(0, 40) : undefined,
          who: m.who, text: m.text.slice(0, 8000), failed: m.failed === true, at: m.at,
          sat: typeof m.sat === "number" ? m.sat : undefined,
          by: typeof m.by === "string" ? m.by.slice(0, 60) : undefined,
          q: m.failed === true && typeof m.q === "string" ? m.q.slice(0, 2000) : undefined,
        }))
    : [];
}

function loadChat() {
  try {
    const kept = storedRows();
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
  try {
    sessionStorage.removeItem("fb_view");
  } catch {
    // nothing kept
  }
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
// Another tab wrote a message: show it here too, without touching what is being typed.
window.addEventListener("storage", (event) => {
  if (event.key !== KEPT.key || !state.me) return;
  if (event.newValue === null) {
    if (!state.messages.length) return;
    state.messages = [];
  } else {
    const have = new Set(state.messages.map(rowKey));
    let fresh = [];
    try {
      fresh = storedRows().filter((m) => !have.has(rowKey(m)));
    } catch {
      return;
    }
    if (!fresh.length) return;
    state.messages = [...state.messages, ...fresh].sort((a, b) => a.at - b.at);
  }
  const log = state.chat?.log;
  if (state.view !== "chat" || !log) return;
  if (state.messages.length) log.replaceChildren(...state.messages.map(paint));
  else renderChat();
});

function waitingCount() {
  return state.messages.filter((m) => m.wait).length;
}

// "Install the app" (add to the home screen). Chrome and its relatives hand over an install prompt to show on a tap;
// an iPhone has no such prompt, so there the same button explains the two taps in Safari.
// Nothing is offered once the page already runs from the home screen, or after "not now".
const install = { prompt: null, node: el("div", { class: "install", hidden: true }), hint: false, declined: false };
const INSTALL_KEY = "fb_install";

function installMode() {
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  let declined = install.declined;
  try {
    declined ||= localStorage.getItem(INSTALL_KEY) === "no";
  } catch {
    // storage is closed: offer it, the person can ignore it
  }
  if (standalone || declined) return null;
  if (install.prompt) return "prompt";
  const ua = navigator.userAgent;
  // An iPad says it is a Mac; the touch screen tells them apart.
  const apple = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  return apple ? "apple" : null;
}

function syncInstall() {
  const mode = installMode();
  install.node.hidden = !mode;
  if (!mode) return install.node.replaceChildren();
  install.node.replaceChildren(
    el("button", { type: "button", text: "להתקין את האפליקציה", onclick: async () => {
      if (mode === "apple") {
        install.hint = !install.hint;
        return syncInstall();
      }
      const prompt = install.prompt;
      // A prompt can be shown once; the browser sends a new one if the person backs out.
      install.prompt = null;
      try {
        await prompt.prompt();
        await prompt.userChoice;
      } catch {
        // the browser refused to show it; the button simply goes away
      }
      syncInstall();
    } }),
    el("button", { class: "quiet", type: "button", text: "לא עכשיו", onclick: () => {
      install.declined = true;
      try {
        localStorage.setItem(INSTALL_KEY, "no");
      } catch {
        // without storage it is hidden until the next visit only
      }
      install.node.hidden = true;
    } }),
  );
  if (mode === "apple" && install.hint) {
    install.node.append(el("p", { text: "ב‑Safari לוחצים על כפתור השיתוף (ריבוע עם חץ למעלה), ואז על ״הוסף למסך הבית״." }));
  }
}

addEventListener("beforeinstallprompt", (event) => {
  // Keep the browser's own banner away; the button on the page shows the prompt when asked.
  event.preventDefault();
  install.prompt = event;
  syncInstall();
});
addEventListener("appinstalled", () => {
  install.prompt = null;
  syncInstall();
});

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
        // Questions that fit most family documents; a tap asks one.
        state.me.documents
          ? el("div", { class: "chips" }, ...SUGGESTIONS.map((q) => el("button", { type: "button", text: q, onclick: () => ask(q) })))
          : null,
      ),
    );
  }
  if (state.me.documents && state.me.docsChangedAt) {
    log.prepend(el("div", { class: "docs-at", text: `המסמכים עודכנו לאחרונה: ${seen(state.me.docsChangedAt)}` }));
  }
  for (const m of state.messages) log.append(paint(m));

  const input = el("textarea", { rows: "1", maxlength: "2000", "aria-label": "שאלה" });
  input.value = state.draft;
  const send = el("button", { class: "primary", type: "submit", text: "שליחה" });
  // The box grows with the text up to its CSS ceiling, so a long question can be read before sending.
  const fit = () => {
    input.style.height = "auto";
    input.style.height = `${input.scrollHeight + 2}px`;
  };
  input.addEventListener("input", () => { state.draft = input.value; fit(); });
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
          fit();
        }
        input.focus();
      },
    },
    input,
    send,
  );
  state.chat = { log, send, input };
  syncComposer();
  syncInstall();
  app.replaceChildren(header(), install.node, log, form);
  fit();
  log.scrollTop = log.scrollHeight;
  // On a phone, focusing opens the keyboard over the screen the person has not read yet.
  if (!matchMedia("(pointer: coarse)").matches) input.focus();
}

// The same three are offered in Telegram (QUICK_QUESTIONS in src/bot.ts): change both together.
const SUGGESTIONS = ["מה התוכנית להיום?", "מתי אוספים היום?", "מה צריך לזכור הערב?"];

/** The send button and the hint in the box say whether another question can go out now. */
function syncComposer() {
  if (!state.chat) return;
  const full = waitingCount() >= MAX_WAITING;
  state.chat.send.disabled = full;
  state.chat.input.placeholder = full ? "מחכים לתשובות. אפשר לשאול עוד כשאחת תגיע." : "לשאול משהו…";
}

// Sends one question. Returns false when it was not sent, so the text stays in the box.
// Several questions may be waiting at once; each answer lands under its own question.
function ask(text) {
  const question = text.trim();
  if (!question || waitingCount() >= MAX_WAITING) return false;
  const mine = { id: newId(), who: "me", text: question, at: Date.now() };
  // One millisecond later, so sorting by time always keeps the answer under its question.
  const answer = { id: newId(), who: "bot", text: "חושב…", wait: true, at: mine.at + 1, q: question };
  const { log } = state.chat;
  log.querySelector(".empty")?.remove();
  state.messages.push(mine);
  log.append(paint(mine));
  // The answer goes right after its question even when an earlier one is still waiting.
  state.messages.push(answer);
  log.append(paint(answer));
  log.scrollTop = log.scrollHeight;
  syncComposer();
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
  answer.text =
    res.status === 401 ? "צריך להיכנס שוב."
    : res.status === 0 ? "התשובה לא הגיעה. כדאי לבדוק שיש אינטרנט."
    : text || "משהו השתבש אצלי. אפשר לשאול שוב בעוד רגע.";
  if (res.status === 401) answer.q = undefined;
  // The server's clock, not the phone's: it is compared with the server's time of the last document change.
  if (typeof body.at === "number") answer.sat = body.at;
  if (typeof body.engine === "string" && body.engine) answer.by = body.engine.slice(0, 60);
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
  syncComposer();
}

// --- shared header -------------------------------------------------------------

function header() {
  const tab = (view, label) =>
    el("button", { type: "button", "aria-pressed": String(state.view === view), text: label, onclick: () => show(view) });
  return el(
    "header",
    { class: "bar" },
    el("h1", { text: "העוזר המשפחתי" }),
    state.me.role === "admin" || state.me.canRead
      ? el("div", { class: "tabs" }, tab("chat", "שאלות"), state.me.canRead ? tab("docs", "מסמכים") : null, state.me.role === "admin" ? tab("admin", "ניהול") : null)
      : el("span", { class: "who", text: state.me.name }),
    el("button", {
      class: "quiet", type: "button", text: "יציאה",
      onclick: async (event) => {
        // Signing out erases the kept conversation, so one stray tap must not do it.
        const button = event.currentTarget;
        if (button.dataset.sure !== "1") {
          button.dataset.sure = "1";
          button.textContent = "לצאת?";
          setTimeout(() => { button.dataset.sure = ""; button.textContent = "יציאה"; }, 4000);
          return;
        }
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
  try {
    sessionStorage.setItem("fb_view", view);
  } catch {
    // the view is simply not remembered
  }
  clearTimeout(pollTimer);
  if (view === "admin") loadAdmin();
  else if (view === "docs") loadDocs();
  else renderChat();
}

// --- the documents, to read ------------------------------------------------------
// What the assistant answers from, shown as it is. It needs no model, so it works when the
// assistant cannot answer. The owner decides whether family members see it.

async function loadDocs() {
  const res = await api("/documents");
  if (res.status === 401) return start();
  if (state.view !== "docs") return;
  const body = el("div", { class: "admin" });
  if (!res.ok) {
    body.append(el("p", { class: "hint", text: res.status === 0 ? NO_CONNECTION : "אי אפשר להציג את המסמכים כרגע." }));
  } else if (!res.body.documents.length) {
    body.append(el("p", { class: "hint", text: "עוד אין מסמכים פעילים." }));
  } else {
    body.append(el("p", { class: "hint", text: "זה מה שהעוזר קורא. אפשר לקרוא כאן גם כשהוא לא עונה." }));
    for (const doc of res.body.documents) {
      body.append(
        el(
          "section",
          { class: "card" },
          el("h2", { text: doc.title }),
          el("div", { class: "meta", text: `עודכן: ${seen(doc.updatedAt)}` }),
          el("div", { class: "doc-text" }, ...linked(doc.text)),
        ),
      );
    }
  }
  app.replaceChildren(header(), body);
}

// --- the owner's screen ----------------------------------------------------------

let pollTimer = 0;
const drafts = new Map();

async function loadAdmin(fromPoll = false) {
  const res = await api("/admin/state");
  if (res.status === 401 || res.status === 403) return start();
  if (!res.ok) {
    flash(NO_CONNECTION);
    state.view = "chat";
    return renderChat();
  }
  const typing = fromPoll && app.contains(document.activeElement) && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
  // A background refresh waits while the owner is typing: redrawing would erase unsaved fields.
  if (typing) {
    pollTimer = setTimeout(() => loadAdmin(true), 6000);
    return;
  }
  state.admin = res.body;
  if (state.view !== "admin") return;
  renderAdmin();
  // While a document is being processed, keep looking until it is ready.
  if (state.admin.documents.some((d) => d.status === "processing")) pollTimer = setTimeout(() => loadAdmin(true), 6000);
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
    card.append(el("div", { class: "meta", text: doc.error || "הופך את הקובץ לדף עובדות. זה לוקח כמה דקות, ואפשר לסגור את העמוד בינתיים." }));
  }
  if (doc.status === "failed") card.append(el("div", { class: "error", text: doc.error || "העיבוד נכשל." }));

  if (doc.status === "ready") {
    if (!doc.engine) card.append(el("div", { class: "meta", text: "קובץ טקסט: נטען כמו שנכתב, בלי שכתוב." }));
    else if (doc.review === "") card.append(el("div", { class: "review clean", text: "✓ נבדק מול המקור, לא נמצאו הבדלים." }));
    else if (doc.review === null) card.append(el("div", { class: "review", text: "דף העובדות לא נבדק מול המקור (המודלים לא היו זמינים). כדאי לעבור עליו." }));
    else card.append(el("div", { class: "review", text: `הערות מהבדיקה מול המקור. כדאי לתקן בדף למטה:\n${doc.review}` }));

    const sheet = el("textarea", { class: "sheet", "aria-label": "דף העובדות" });
    sheet.value = drafts.get(doc.id) ?? doc.sheet;
    sheet.addEventListener("input", () => drafts.set(doc.id, sheet.value));
    const active = el("input", { type: "checkbox", checked: doc.active });
    const saveError = el("div", { class: "error", hidden: true });
    card.append(
      el("div", { class: "meta", text: "זה מה שהעוזר קורא. אפשר לתקן כאן ישירות." }),
      sheet,
      el(
        "div",
        { class: "row" },
        el("label", { class: "check" }, active, "פעיל: העוזר עונה לפיו"),
        el("span", { class: "grow" }),
        el("button", {
          class: "primary", type: "button", text: "שמירה",
          onclick: async (event) => {
            const button = event.currentTarget;
            button.disabled = true;
            saveError.hidden = true;
            const res = await postJson(`/admin/documents/${doc.id}`, { title: title.value, sheet: sheet.value, active: active.checked }, "PUT");
            if (res.status === 401 || res.status === 403) return start();
            if (!res.ok) {
              button.disabled = false;
              saveError.hidden = false;
              saveError.textContent = res.status === 0 ? NO_CONNECTION : res.body.error || "לא נשמר. אפשר לנסות שוב.";
              return;
            }
            drafts.delete(doc.id);
            flash("נשמר ✓");
            loadAdmin();
          },
        }),
      ),
      saveError,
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

/** "לפני 5 דקות", "היום 14:05", "18.12 14:05". */
function seen(at) {
  const minutes = Math.round((Date.now() - at) / 60000);
  if (minutes < 2) return "עכשיו";
  if (minutes < 60) return `לפני ${minutes} דקות`;
  return new Date(at).toDateString() === new Date().toDateString() ? `היום ${when(at)}` : when(at);
}

function renderAdmin() {
  const a = state.admin;
  const file = el("input", { type: "file", accept: ".pdf,.txt,.md,application/pdf,text/plain,text/markdown", hidden: true });
  const uploadError = el("div", { class: "error", hidden: true });
  const uploadLabel = "העלאת קובץ (PDF או טקסט)";
  const upload = el("button", { class: "primary", type: "button", text: uploadLabel, onclick: () => file.click() });
  file.addEventListener("change", async () => {
    const chosen = file.files[0];
    if (!chosen) return;
    uploadError.hidden = true;
    if (chosen.size > a.limits.uploadBytes) {
      uploadError.hidden = false;
      uploadError.textContent = "הקובץ גדול מדי (עד 10MB).";
      return;
    }
    // A PDF is read here, in the browser, into plain text the owner checks before saving.
    // Nothing is uploaded until "שמירה", and no model is involved.
    if (chosen.type === "application/pdf" || /\.pdf$/i.test(chosen.name)) {
      upload.disabled = true;
      upload.textContent = "קורא את הקובץ…";
      let result = null;
      try {
        const { pdfToText } = await import("./pdf-text.mjs");
        result = await pdfToText(await chosen.arrayBuffer());
      } catch {
        // shown below
      }
      upload.disabled = false;
      upload.textContent = uploadLabel;
      file.value = "";
      if (!result || !result.text.trim()) {
        uploadError.hidden = false;
        uploadError.textContent = "לא הצלחתי לקרוא טקסט מהקובץ. אם זה PDF סרוק (צילום של דף), צריך להקליד או להדביק את הטקסט.";
        return;
      }
      paste.hidden = false;
      pasteTitle.value = chosen.name.replace(/\.pdf$/i, "").slice(0, 80);
      pasteText.value = result.text;
      pasteNote.hidden = false;
      pasteNote.textContent = ["זה הטקסט שנקרא מהקובץ, והוא עוד לא נשמר. כדאי לעבור עליו מול המקור לפני השמירה: טבלאות (מי, מתי, איפה), מספרי טלפון וטווחי שעות. תמונות, מפות וצבעים לא נקראים.", ...result.warnings].join("\n");
      pasteText.focus();
      paste.scrollIntoView({ block: "start" });
      return;
    }
    upload.disabled = true;
    upload.textContent = "מעלה…";
    const res = await api("/admin/documents", {
      method: "POST",
      headers: { "content-type": chosen.type || "application/octet-stream", "x-file-name": encodeURIComponent(chosen.name) },
      body: chosen,
    });
    if (res.status === 401 || res.status === 403) return start();
    if (!res.ok) {
      upload.disabled = false;
      upload.textContent = uploadLabel;
      uploadError.hidden = false;
      uploadError.textContent = res.status === 0 ? NO_CONNECTION : res.body.error || "ההעלאה נכשלה. אפשר לנסות שוב.";
      return;
    }
    loadAdmin();
  });

  const carersRead = el("input", { type: "checkbox", checked: a.carersRead });
  carersRead.addEventListener("change", async () => {
    const res = await postJson("/admin/settings", { carersRead: carersRead.checked });
    if (res.status === 401 || res.status === 403) return start();
    if (!res.ok) {
      carersRead.checked = !carersRead.checked;
      return flash(NO_CONNECTION);
    }
    flash(carersRead.checked ? "נשמר ✓ בני המשפחה רואים עכשיו את לשונית ״מסמכים״" : "נשמר ✓ המסמכים מוצגים רק לכם");
    state.me.canRead = true;
  });

  const pasteTitle = el("input", { type: "text", maxlength: "80", placeholder: "שם המסמך", "aria-label": "שם המסמך" });
  const pasteText = el("textarea", { class: "sheet", placeholder: "כותבים או מדביקים כאן את העובדות. שורה לכל עובדה עובדת הכי טוב.", "aria-label": "טקסט המסמך" });
  const pasteNote = el("div", { class: "review", hidden: true });
  const paste = el(
    "div",
    { class: "card", hidden: true },
    pasteNote,
    pasteTitle,
    pasteText,
    el("div", { class: "row" }, el("span", { class: "grow" }), el("button", {
      class: "primary", type: "button", text: "שמירה",
      onclick: async (event) => {
        event.target.disabled = true;
        const button = event.currentTarget;
        const res = await postJson("/admin/texts", { title: pasteTitle.value, text: pasteText.value });
        if (res.status === 401 || res.status === 403) return start();
        if (!res.ok) {
          button.disabled = false;
          uploadError.hidden = false;
          uploadError.textContent = res.status === 0 ? NO_CONNECTION : res.body.error || "לא נשמר. אפשר לנסות שוב.";
          return;
        }
        flash(res.body.note || "נשמר ✓");
        loadAdmin();
      },
    })),
  );
  const pasteButton = el("button", { type: "button", text: "כתיבה או הדבקה של טקסט", onclick: () => { paste.hidden = !paste.hidden; if (!paste.hidden) pasteTitle.focus(); } });

  const documents = el(
    "section",
    {},
    el("h2", { text: "מסמכים" }),
    el("p", { class: "hint", text: "טקסט שכותבים או מדביקים נשמר בדיוק כמו שהוא. מקובץ PDF הטקסט נקרא כאן בדפדפן ומוצג לבדיקה לפני השמירה. העוזר עונה רק לפי מסמכים פעילים." }),
    el("p", { class: "hint", text: `בשימוש: ${a.chars.active.toLocaleString("he")} מתוך ${a.chars.limit.toLocaleString("he")} תווים פעילים.` }),
    el("div", { class: "row" }, upload, pasteButton, file),
    el("label", { class: "check" }, carersRead, "בני המשפחה יכולים לקרוא את המסמכים הפעילים בעצמם (לשונית ״מסמכים״), גם כשהעוזר לא עונה"),
    uploadError,
    paste,
    ...(a.documents.length ? a.documents.map(documentCard) : [el("p", { class: "hint", text: "עוד אין מסמכים." })]),
  );

  const revoke = (kind, id, label) =>
    el("button", {
      class: "danger", type: "button", text: "ניתוק",
      onclick: async () => {
        if (!confirm(kind === "chat" ? "לנתק את הצ'אט ולחסום אותו? התזכורות שלו יבוטלו." : `לנתק את ${label}? כדי לחזור צריך להיכנס שוב עם הקוד.`)) return;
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
        el(
          "li",
          {},
          el("span", {}, `${s.name}${s.role === "admin" ? " (ניהול)" : ""}`, el("span", { class: "meta", text: ` · באתר · נראה לאחרונה ${seen(s.lastSeen)}` })),
          s.self ? el("span", { class: "meta", text: "זה אתם" }) : revoke("session", s.id, s.name),
        ),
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
    el("p", { class: "hint", text: "ניתוק מוציא מכשיר אחד, ומי שמחזיק בקוד יכול להיכנס שוב. כדי לסיים את הגישה של כולם מחליפים את JOIN_CODE ב‑Cloudflare: כל מי שנכנס איתו מנותק מיד." }),
  );

  const engines = el(
    "section",
    {},
    el("h2", { text: "מודלים" }),
    el("p", { class: "hint", text: a.engines.answer.length ? "לפי סדר הניסיון:" : "לא הוגדר מפתח למודל, ולכן העוזר לא יכול לענות." }),
    el("div", { class: "meta ltr", text: a.engines.answer.join("  →  ") }),
    el("p", { class: "hint", text: `שאלות ב‑24 השעות האחרונות: ${a.usage.today} מתוך ${a.usage.limit}. המודלים החינמיים מספיקים בפועל לכ‑130 שאלות ביום על מסמך של חמישה עמודים, ופחות כשהמסמכים ארוכים יותר.` }),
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
  let view = state.view;
  try {
    view = sessionStorage.getItem("fb_view") || view;
  } catch {
    // keep the default
  }
  show(view === "admin" && state.me.role === "admin" ? "admin" : view === "docs" && state.me.canRead ? "docs" : "chat");
}

start();
