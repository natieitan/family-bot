// A starting point for a browser check of the page, not a test suite.
// It serves public/ with python3 -m http.server, answers /api/* from a fake, and drives
// the page in headless Chromium through Playwright. Copy it to the session scratchpad,
// add the scenario your change needs, and run it from the repository root:
//
//   node <copy>.mjs            exit 0 = every row passed
//
// Nothing here reaches the network, the live bot or a model. Texts are invented.

import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(process.argv[2] ?? "public");
const PORT = Number(process.env.PORT ?? 8765);
const ORIGIN = `http://127.0.0.1:${PORT}`;

// Playwright is not a dependency of this repository. Use the machine's copy.
function loadPlaywright() {
  const places = [process.cwd() + "/", process.env.PLAYWRIGHT_DIR, "/opt/node22/lib/node_modules/"].filter(Boolean);
  for (const place of places) {
    try {
      return createRequire(place.endsWith("/") ? place : place + "/")("playwright");
    } catch {
      // try the next place
    }
  }
  throw new Error("Playwright not found. Set PLAYWRIGHT_DIR to the folder that holds node_modules/playwright.");
}

const rows = [];
const row = (name, ok, detail = "") => {
  rows.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};

/** One fake server per scenario: change `fake` between scenarios, and read `seen` to assert what the page sent. */
function fakeApi(context, fake, seen) {
  return context.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice("/api".length);
    seen.push({ method: request.method(), path, body: request.postData() });
    const reply = fake[`${request.method()} ${path}`];
    if (!reply) return route.fulfill({ status: 404, contentType: "application/json", body: '{"error":"not found"}' });
    if (reply === "offline") return route.abort("internetdisconnected");
    if (reply.delayMs) await new Promise((r) => setTimeout(r, reply.delayMs));
    return route.fulfill({ status: reply.status ?? 200, contentType: "application/json", body: JSON.stringify(reply.body ?? {}) });
  });
}

async function main() {
  if (!existsSync(resolve(ROOT, "index.html"))) throw new Error(`no index.html under ${ROOT}`);
  const server = spawn("python3", ["-m", "http.server", String(PORT), "--bind", "127.0.0.1", "--directory", ROOT], { stdio: "ignore" });
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  try {
    for (let i = 0; i < 50; i++) {
      if (await fetch(ORIGIN).then((r) => r.ok, () => false)) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    // Scenario 1: not signed in. A fresh context per scenario, so nothing is left from the one before.
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "he-IL" });
      const seen = [];
      const errors = [];
      await fakeApi(context, { "GET /me": { status: 401, body: { error: "signed out" } } }, seen);
      const page = await context.newPage();
      page.on("pageerror", (e) => errors.push(String(e)));
      await page.goto(ORIGIN);
      await page.waitForSelector("#app input");
      row("signed out: a sign-in field is shown", (await page.locator("#app input").count()) > 0);
      row("signed out: the page asked who it is", seen.some((s) => s.path === "/me"));
      row("signed out: no script errors", errors.length === 0, errors.join(" | "));
      row("signed out: nothing overflows at 390px", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await context.close();
    }

    // Scenario 2: signed in, one question, the answer comes from the fake.
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "he-IL" });
      const seen = [];
      const answer = "תשובה לדוגמה מהשרת המדומה";
      await fakeApi(context, {
        "GET /me": { body: { name: "בודק", role: "member", documents: 1 } },
        "POST /ask": { body: { ok: true, text: answer }, delayMs: 300 },
      }, seen);
      const page = await context.newPage();
      await page.goto(ORIGIN);
      const box = page.locator("#app textarea, #app input[type=text]").first();
      await box.waitFor();
      await box.fill("שאלה לדוגמה");
      await box.press("Enter");
      // Wait for the condition, never for a fixed time.
      await page.getByText(answer).waitFor({ timeout: 5000 }).then(() => row("signed in: the answer is shown", true), () => row("signed in: the answer is shown", false));
      const asked = seen.find((s) => s.path === "/ask");
      row("signed in: the question was sent once", seen.filter((s) => s.path === "/ask").length === 1, asked?.body ?? "nothing sent");
      await context.close();
    }
  } finally {
    await browser.close();
    server.kill();
  }
  process.exit(rows.every(Boolean) ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
