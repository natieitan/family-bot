// Browser check of the page in public/, with the API faked. Run by hand: node scripts/page-check.cjs
// It needs Playwright with a Chromium on the machine (not a dependency of this project, so it is
// not part of `npm test` or CI). Exits non-zero and prints what failed.

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const ROOT = path.join(__dirname, "..", "public");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };

function serve() {
  const server = http.createServer((req, res) => {
    const file = path.join(ROOT, decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/\/$/, "/index.html"));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" }).end(fs.readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

const failures = [];
function check(name, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : `: ${detail}`}`);
  if (!ok) failures.push(name);
}

/** A faked server: tests flip these fields to choose what the next request gets. */
function fake(page) {
  const f = { me: "in", role: "member", documents: 1, ask: "ok", askDelay: 0, login: "ok", logout: "ok", answer: (q) => `תשובה ל-${q}`, admin: null, save: "ok", canRead: false, docsChangedAt: 0, at: () => Date.now() };
  const down = (r) => r.abort();
  page.route("**/api/me", (r) => (f.me === "down" ? down(r) : f.me === "in" ? r.fulfill({ json: { name: "סבתא", role: f.role, documents: f.documents, canRead: f.canRead || f.role === "admin", docsChangedAt: f.docsChangedAt } }) : r.fulfill({ status: 401, json: {} })));
  page.route("**/api/documents", (r) => (f.canRead || f.role === "admin" ? r.fulfill({ json: { documents: [{ title: "תוכנית", text: "איסוף ב-16:30.\nגננת: 052-1234567", updatedAt: Date.now() - 7200e3 }] } }) : r.fulfill({ status: 403, json: { error: "off" } })));
  page.route("**/api/admin/settings", (r) => r.fulfill({ json: { ok: true } }));
  page.route("**/api/login", (r) => {
    if (f.login === "down") return down(r);
    if (f.login === "wrong") return r.fulfill({ status: 401, json: { error: "הקוד לא נכון." } });
    f.me = "in";
    return r.fulfill({ json: { name: "סבתא", role: f.role } });
  });
  page.route("**/api/logout", (r) => {
    if (f.logout === "down") return down(r);
    f.me = "out";
    return r.fulfill({ json: { ok: true } });
  });
  page.route("**/api/ask", async (r) => {
    const q = JSON.parse(r.request().postData()).question;
    if (f.askDelay) await new Promise((x) => setTimeout(x, f.askDelay));
    if (f.ask === "down") return down(r);
    if (f.ask === "500") return r.fulfill({ status: 500, json: {} });
    if (f.ask === "401") return r.fulfill({ status: 401, json: {} });
    return r.fulfill({ json: { ok: true, text: f.answer(q), at: f.at(), ...(f.engine ? { engine: f.engine } : {}) } }).catch(() => {});
  });
  page.route("**/api/admin/state", (r) => r.fulfill({ json: f.admin }));
  page.route("**/api/admin/documents/*", (r) => (f.save === "ok" ? r.fulfill({ json: { ok: true } }) : r.fulfill({ status: 400, json: { ok: false, error: "לא נשמר: דף ריק אי אפשר לשמור." } })));
  page.route("**/api/admin/texts", (r) => r.fulfill({ json: { ok: true } }));
  return f;
}

const ADMIN = {
  documents: [
    { id: 1, title: "תוכנית", status: "ready", sourceName: "plan.txt", chars: 3300, engine: null, review: null, sheet: "שורה ראשונה", active: true, error: null },
    { id: 2, title: "בעיבוד", status: "processing", sourceName: "b.pdf", chars: 0, engine: null, review: null, sheet: "", active: false, error: null },
  ],
  chats: [],
  sessions: [{ id: 1, name: "אבא", role: "admin", lastSeen: Date.now(), self: true }, { id: 2, name: "סבתא", role: "member", lastSeen: Date.now() - 3600e3 * 5, self: false }],
  events: [],
  chars: { active: 3300, limit: 300000 },
  engines: { answer: ["workers-ai:a", "workers-ai:b"], pdf: false },
  usage: { today: 12, limit: 300 },
  carersRead: false,
  telegram: false,
  limits: { uploadBytes: 10485760 },
};

async function main() {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const f = fake(page);
  const box = () => page.locator("textarea").first();
  const texts = () => page.locator(".msg").allInnerTexts();
  const stored = () => page.evaluate(() => localStorage.getItem("fb_chat"));
  const send = async (q) => {
    await box().fill(q);
    await box().press("Enter");
  };

  // --- no connection ---
  f.me = "down";
  await page.goto(base);
  check("offline at start shows a retry screen", (await page.getByRole("button", { name: "לנסות שוב" }).count()) === 1);
  f.me = "out";
  await page.getByRole("button", { name: "לנסות שוב" }).click();
  await page.waitForSelector("form.center");

  // --- sign in ---
  f.login = "down";
  await page.locator("input[type=text]").fill("סבתא");
  await page.locator("input[dir=ltr]").fill("12345678");
  await page.getByRole("button", { name: "כניסה" }).click();
  await page.waitForTimeout(200);
  check("sign-in without a connection says so and frees the button", (await page.locator(".error").innerText()).includes("אינטרנט") && !(await page.getByRole("button", { name: "כניסה" }).isDisabled()));

  f.login = "wrong";
  await page.goto(`${base}#c=WRONGCODE123`);
  await page.reload();
  await page.waitForSelector("form.center");
  check("an invite link hides the code field", (await page.locator("input[dir=ltr]").count()) === 0);
  await page.locator("input[type=text]").fill("סבתא");
  await page.getByRole("button", { name: "כניסה" }).click();
  await page.waitForTimeout(200);
  check("a refused link code opens the code field and keeps the name", (await page.locator("input[dir=ltr]").count()) === 1 && (await page.locator("input[type=text]").inputValue()) === "סבתא" && (await page.locator(".error").innerText()).includes("קישור"));
  f.login = "ok";
  await page.locator("input[dir=ltr]").fill("12345678");
  await page.getByRole("button", { name: "כניסה" }).click();
  await page.waitForSelector("textarea");

  // --- empty state and suggestions ---
  check("the empty state says there are no reminders", (await page.locator(".empty").innerText()).includes("אין כאן תזכורות"));
  await page.locator(".chips button").first().click();
  await page.waitForTimeout(200);
  check("a suggestion asks its question", (await texts()).length === 2);

  // --- several questions, order, cap ---
  f.askDelay = 600;
  f.answer = (q) => `תשובה ל-${q}`;
  await send("א");
  await send("ב");
  await send("ג");
  check("the send button is disabled at three waiting", await page.locator(".composer button").isDisabled());
  check("the box says why", (await box().getAttribute("placeholder")).includes("מחכים"));
  await send("ד");
  check("a fourth question stays in the box", (await box().inputValue()) === "ד");
  await box().fill("טיוטה");
  await page.waitForTimeout(900);
  check("typing is not disturbed when answers arrive", (await box().inputValue()) === "טיוטה");
  const all = await texts();
  check("each answer sits under its own question", ["א", "ב", "ג"].every((q) => all[all.findIndex((t) => t.startsWith(`${q}\n`)) + 1]?.startsWith(`תשובה ל-${q}`)), JSON.stringify(all));
  check("every message shows a time", all.every((t) => /\d\d:\d\d$/.test(t)));
  f.askDelay = 0;
  await box().fill("");

  // --- failures and asking again ---
  f.ask = "down";
  await send("מתי אוספים?");
  await page.waitForTimeout(200);
  f.ask = "500";
  await send("ועוד");
  await page.waitForTimeout(200);
  const failed = await page.locator(".msg.failed").allInnerTexts();
  check("no connection and a server error read differently", failed.length === 2 && failed[0].includes("אינטרנט") && failed[1].includes("השתבש"));
  f.ask = "ok";
  await page.locator(".again").first().click();
  await page.waitForTimeout(200);
  check("ask again resends the question and removes its button", (await texts()).at(-2).startsWith("מתי אוספים?") && (await page.locator(".again").count()) === 1);
  // The owner's page is told which model answered; it is shown under the answer and kept across a refresh.
  f.engine = "model-x-1";
  await box().fill("מי ענה?");
  await box().press("Enter");
  await page.waitForTimeout(300);
  check("the answering model is shown when the server names it", (await page.locator(".msg.bot .by").last().innerText()) === "model-x-1" && (await page.locator(".by").count()) === 1);
  f.engine = undefined;

  // --- links and phone numbers ---
  f.answer = () => "המרפאה: https://example.com/clinic/hours. המפה (https://example.com/a?b=1) והטלפון 054-7434342, או 09-8619854. קוד שער *1234#";
  await send("קישורים");
  await page.waitForTimeout(200);
  const hrefs = await page.locator(".msg").last().locator("a").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
  check("links end before the punctuation and phones dial", JSON.stringify(hrefs) === JSON.stringify(["https://example.com/clinic/hours", "https://example.com/a?b=1", "tel:0547434342", "tel:098619854"]), JSON.stringify(hrefs));
  f.answer = () => "חיוג מהיר *6060, הפניה **21*0501234567#, שעות 8:00 - 12:45, וגם ב-0501234567";
  await send("קודים");
  await page.waitForTimeout(200);
  const last = page.locator(".msg").last();
  const kept = await last.locator("bdi[dir=ltr]").allInnerTexts();
  check("dial codes and spaced ranges keep their written order and are not links", JSON.stringify(kept) === JSON.stringify(["*6060", "**21*0501234567#", "8:00 - 12:45"]) && JSON.stringify(await last.locator("a").evaluateAll((as) => as.map((a) => a.getAttribute("href")))) === JSON.stringify(["tel:0501234567"]), JSON.stringify(kept));
  f.answer = (q) => `תשובה ל-${q}`;

  // --- an answer given before the documents changed ---
  check("no stale note while the documents are unchanged", (await page.locator(".stale").count()) === 0);
  f.docsChangedAt = Date.now() + 60000;
  f.canRead = true;
  await page.reload();
  await page.waitForSelector("textarea");
  check("answers older than the last document change say so", (await page.locator(".stale").count()) > 0 && (await page.locator(".docs-at").count()) === 1);
  await page.getByRole("button", { name: "מסמכים" }).click();
  await page.waitForSelector(".doc-text");
  check("family members can read the documents when the owner allows it", (await page.locator(".doc-text").innerText()).includes("16:30") && (await page.locator(".doc-text a").getAttribute("href")) === "tel:0521234567");
  await page.getByRole("button", { name: "שאלות" }).click();
  await page.waitForSelector("textarea");
  f.docsChangedAt = 0;
  f.canRead = false;

  // --- refresh, kept conversation, two tabs ---
  const before = (await texts()).length;
  await page.reload();
  await page.waitForSelector("textarea");
  check("the conversation survives a refresh", (await texts()).length === before);
  const second = await context.newPage();
  fake(second);
  await second.goto(base);
  await second.waitForSelector("textarea");
  await second.locator("textarea").fill("מהלשונית השנייה");
  await second.locator("textarea").press("Enter");
  await page.waitForTimeout(400);
  check("a message from another tab appears here", (await texts()).some((t) => t.startsWith("מהלשונית השנייה")));
  await send("מהראשונה");
  await page.waitForTimeout(300);
  await second.reload();
  await second.waitForSelector("textarea");
  const both = await second.locator(".msg").allInnerTexts();
  check("two tabs keep each other's messages", both.some((t) => t.startsWith("מהלשונית השנייה")) && both.some((t) => t.startsWith("מהראשונה")));
  await second.close();

  // --- sign out ---
  await box().fill("טיוטה סודית");
  f.logout = "down";
  await page.getByRole("button", { name: "יציאה" }).click();
  check("sign-out asks once before acting", (await page.getByRole("button", { name: "לצאת?" }).count()) === 1 && (await stored()) !== null);
  await page.getByRole("button", { name: "לצאת?" }).click();
  await page.waitForTimeout(200);
  check("a sign-out that did not reach the server stays signed in", (await page.locator("textarea").count()) === 1 && (await stored()) !== null);
  f.logout = "ok";
  await page.getByRole("button", { name: "יציאה" }).click();
  await page.getByRole("button", { name: "לצאת?" }).click();
  await page.waitForSelector("form.center");
  check("sign-out clears the kept conversation", (await stored()) === null);
  await page.locator("input[type=text]").fill("דוד");
  await page.locator("input[dir=ltr]").fill("12345678");
  await page.getByRole("button", { name: "כניסה" }).click();
  await page.waitForSelector("textarea");
  check("the next person does not see the previous draft", (await box().inputValue()) === "");

  // --- a refused session ---
  f.ask = "401";
  f.askDelay = 300;
  await send("א");
  await send("ב");
  f.me = "out";
  await page.waitForSelector("form.center");
  await page.locator("input[type=text]").fill("מקליד");
  await page.waitForTimeout(600);
  check("a refused session clears the conversation and redraws sign-in once", (await stored()) === null && (await page.locator("input[type=text]").inputValue()) === "מקליד");
  f.ask = "ok";
  f.askDelay = 0;

  // --- the owner's screen ---
  f.role = "admin";
  f.admin = ADMIN;
  await page.locator("input[dir=ltr]").fill("12345678");
  await page.getByRole("button", { name: "כניסה" }).click();
  await page.waitForSelector("textarea");
  await page.getByRole("button", { name: "ניהול" }).click();
  await page.waitForSelector(".admin");
  check("the owner has the switch for the documents tab", (await page.locator(".admin").innerText()).includes("יכולים לקרוא"));
  const pasteCard = page.locator(".card").filter({ has: page.locator("input[placeholder='שם המסמך']") });
  check("the paste form starts closed", !(await pasteCard.isVisible()));
  await page.getByRole("button", { name: "כתיבה או הדבקה של טקסט" }).click();
  await page.locator("input[placeholder='שם המסמך']").fill("כותרת שלא נשמרה");
  await page.waitForTimeout(6800);
  check("the background refresh does not erase what the owner is typing", (await page.locator("input[placeholder='שם המסמך']").inputValue()) === "כותרת שלא נשמרה");
  f.save = "bad";
  await page.locator(".card").filter({ hasText: "plan.txt" }).getByRole("button", { name: "שמירה" }).click();
  await page.waitForTimeout(200);
  check("a failed save says why, next to the button", (await page.locator(".card").filter({ hasText: "plan.txt" }).locator(".error").innerText()).includes("דף ריק"));
  check("the owner sees when each person was last seen and today's use", (await page.locator(".admin").innerText()).includes("נראה לאחרונה") && (await page.locator(".admin").innerText()).includes("12 מתוך 300"));
  await page.reload();
  await page.waitForSelector(".admin");
  check("a refresh stays on the owner's screen", true);

  // --- small screen ---
  await page.setViewportSize({ width: 390, height: 400 });
  await page.getByRole("button", { name: "שאלות" }).click();
  await page.waitForSelector("textarea");
  check("no sideways scrolling at keyboard height", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await box().fill("שורה\nשורה\nשורה\nשורה");
  check("the question box grows with the text", (await box().evaluate((e) => e.clientHeight)) > 70);

  // --- add to home screen ---
  await page.setViewportSize({ width: 390, height: 800 });
  const fire = () => page.evaluate(() => {
    const e = new Event("beforeinstallprompt", { cancelable: true });
    e.prompt = async () => { window.prompted = (window.prompted || 0) + 1; };
    e.userChoice = Promise.resolve({ outcome: "dismissed" });
    dispatchEvent(e);
    return e.defaultPrevented;
  });
  const bar = page.locator(".install");
  check("the browser's own install banner is held back and the page offers a button", (await fire()) === true && (await bar.getByRole("button", { name: "להתקין את האפליקציה" }).count()) === 1);
  await bar.getByRole("button", { name: "להתקין את האפליקציה" }).click();
  await page.waitForTimeout(100);
  check("the button shows the browser's prompt once and then goes away", (await page.evaluate(() => window.prompted)) === 1 && !(await bar.isVisible()));
  await fire();
  await bar.getByRole("button", { name: "לא עכשיו" }).click();
  await page.reload();
  await page.waitForSelector("textarea");
  await fire();
  check("not now is remembered after a refresh", !(await bar.isVisible()));
  await page.evaluate(() => localStorage.removeItem("fb_install"));

  // An iPhone has no install prompt: the same button explains the two taps instead.
  const phone = await browser.newContext({ viewport: { width: 390, height: 800 }, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" });
  const iphone = await phone.newPage();
  iphone.on("pageerror", (e) => errors.push(String(e)));
  fake(iphone);
  await iphone.goto(base);
  await iphone.waitForSelector("textarea");
  await iphone.locator(".install").getByRole("button", { name: "להתקין את האפליקציה" }).click();
  check("on an iPhone the button explains how", (await iphone.locator(".install p").innerText()).includes("הוסף למסך הבית"));
  check("the install bar does not widen the page", await iphone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await phone.close();

  check("no script errors on the page", errors.length === 0, errors.join(" | "));
  await browser.close();
  server.close();
  console.log(failures.length ? `\n${failures.length} failed` : "\nall passed");
  process.exit(failures.length ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
