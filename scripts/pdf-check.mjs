// Browser check of public/pdf-text.mjs. Run by hand:
//   node scripts/pdf-check.mjs              a PDF made here, with invented text, and exact assertions
//   node scripts/pdf-check.mjs <file.pdf>   prints the text of that PDF (and its warnings to stderr)
// It needs Playwright with a Chromium on the machine (not a dependency of this project, so it is
// not part of `npm test` or CI). The page is served with the Content-Security-Policy from
// public/_headers, so a violation by the module or by pdf.js fails the check.
// Never commit a family document or its text: pass a path outside the repository.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

// require, not import: Playwright is installed globally on the machine, and only require looks there.
const { chromium } = createRequire(import.meta.url)("playwright");

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".pdf": "application/pdf" };
// Directives the module needs beyond public/_headers. None today: the worker is a same-origin
// module script, which script-src 'self' covers.
const EXTRA_CSP = "";

function siteCsp() {
  const line = fs.readFileSync(path.join(ROOT, "_headers"), "utf8").split("\n").find((l) => l.trim().startsWith("Content-Security-Policy:"));
  if (!line) throw new Error("no Content-Security-Policy in public/_headers");
  return line.trim().slice("Content-Security-Policy:".length).trim() + EXTRA_CSP;
}

// The test page lives here, not in public/: an HTML shell and a script that runs the module.
const PAGE = `<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8"><title>pdf-check</title><script type="module" src="/__pdf-check.js"></script>`;
const PAGE_JS = `
import { pdfToText } from "./pdf-text.mjs";
window.violations = [];
document.addEventListener("securitypolicyviolation", (e) => window.violations.push(e.violatedDirective + " " + e.blockedURI));
window.run = async () => {
  const data = await (await fetch("/__input.pdf")).arrayBuffer();
  const started = performance.now();
  const result = await pdfToText(data);
  return { ...result, ms: Math.round(performance.now() - started) };
};
window.ready = true;
`;

function serve(csp, input) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x").pathname;
    const send = (type, body) => res.writeHead(200, { "content-type": type, "content-security-policy": csp, "x-content-type-options": "nosniff" }).end(body);
    if (url === "/__pdf-check.html") return send("text/html", PAGE);
    if (url === "/__pdf-check.js") return send("text/javascript", PAGE_JS);
    if (url === "/__input.pdf") return send("application/pdf", input.pdf);
    const file = path.join(ROOT, decodeURIComponent(url));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return res.writeHead(404).end();
    send(TYPES[path.extname(file)] ?? "application/octet-stream", fs.readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

// Invented content. It holds the cases that plain extractors get wrong in Hebrew: a time range
// with a dash, a number glued to a Hebrew prefix, a phone number in brackets, a Latin phrase, and
// a table whose cells must stay with their row.
const SAMPLE = `<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8">
<style>body{font-family:sans-serif;font-size:12pt} td,th{border:1px solid #888;padding:6px 14px;text-align:right} table{border-collapse:collapse}</style>
<h2>סידור איסוף לדוגמה</h2>
<p>האיסוף מהגן בין 15:30–16:15, ולא אחרי 16:30. אפשר להתקשר למיכל הגננת (050-5550123) מ-07:30 עד 17:00.</p>
<p>הסירופ: 2.5 מ"ל, פעם ביום. הכתובת נמצאת ב-Google Maps.</p>
<table><tr><th>יום</th><th>שעה</th><th>מי אוסף</th></tr>
<tr><td>ראשון</td><td>16:00</td><td>דודה נועה</td></tr>
<tr><td>שני</td><td>13:15–13:45</td><td>סבא אורי</td></tr>
<tr><td>שלישי</td><td>עד 17:00</td><td>השכנה תמר</td></tr></table>`;
const EXPECTED = [
  "האיסוף מהגן בין 15:30–16:15, ולא אחרי 16:30.",
  "אפשר להתקשר למיכל הגננת (050-5550123) מ-07:30 עד 17:00.",
  'הסירופ: 2.5 מ"ל, פעם ביום. הכתובת נמצאת ב-Google Maps.',
  "יום: שעה | מי אוסף",
  "ראשון: 16:00 | דודה נועה",
  "שני: 13:15–13:45 | סבא אורי",
  "שלישי: עד 17:00 | השכנה תמר",
];

const failures = [];
function check(name, ok, detail = "") {
  console.error(`${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : `: ${detail}`}`);
  if (!ok) failures.push(name);
}

const given = process.argv[2];
const browser = await chromium.launch();
const input = { pdf: null };
const server = await serve(siteCsp(), input);
try {
  if (given) input.pdf = fs.readFileSync(given);
  else {
    const maker = await browser.newPage();
    await maker.setContent(SAMPLE);
    input.pdf = await maker.pdf({ format: "A4" });
    await maker.close();
  }
  const page = await browser.newPage();
  const consoleErrors = [];
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
  page.on("pageerror", (e) => consoleErrors.push(String(e)));
  let workers = 0;
  page.on("worker", () => workers++);
  const outside = [];
  page.on("request", (r) => r.url().startsWith(`http://127.0.0.1:${server.address().port}/`) || outside.push(r.url()));
  await page.goto(`http://127.0.0.1:${server.address().port}/__pdf-check.html`);
  await page.waitForFunction(() => window.ready === true);
  const first = await page.evaluate(() => window.run());
  const second = await page.evaluate(() => window.run());
  const violations = await page.evaluate(() => window.violations);

  check("no Content-Security-Policy violation", violations.length === 0, violations.join("; "));
  check("no error in the console", consoleErrors.length === 0, consoleErrors.join("; "));
  check("pdf.js ran in its worker, off the page's thread", workers > 0);
  check("nothing requested from another origin", outside.length === 0, outside.join("; "));
  check("no invisible direction marks in the text", !/[\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/.test(first.text));
  check("the same text on a second run", first.text === second.text);
  console.error(`pages: ${first.pages} · first run ${first.ms} ms (loads pdf.js) · second run ${second.ms} ms`);
  for (const w of first.warnings) console.error(`warning: ${w}`);

  if (given) process.stdout.write(first.text + "\n");
  else {
    for (const line of EXPECTED) check(`has: ${line}`, first.text.includes(line), JSON.stringify(first.text));
    check("one page", first.pages === 1);
    check("warns about the dash range", first.warnings.some((w) => w.includes("טווח")), JSON.stringify(first.warnings));
  }
} finally {
  await browser.close();
  server.close();
}
if (failures.length) {
  console.error(`\n${failures.length} failed`);
  process.exit(1);
}
console.error("\nall passed");
