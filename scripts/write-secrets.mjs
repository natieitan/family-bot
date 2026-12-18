#!/usr/bin/env node
// Checks the deploy secrets and writes them to the file wrangler uploads from.
import { writeFileSync } from "node:fs";

const fail = (message) => {
  console.error(message);
  process.exit(1);
};
const out = {};
for (const name of ["JOIN_CODE", "ADMIN_CODE", "GEMINI_API_KEY"]) {
  if (!process.env[name]) fail(`Missing secret: ${name}`);
  out[name] = process.env[name];
}
// The codes travel inside links (a t.me invite, the page address), which limits their alphabet.
for (const name of ["JOIN_CODE", "ADMIN_CODE"]) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(out[name])) fail(`${name} must be 16-64 characters of A-Z, a-z, 0-9, _ or -.`);
}
if (out.JOIN_CODE === out.ADMIN_CODE) fail("JOIN_CODE and ADMIN_CODE must differ: one lets the family in, the other makes its holder the owner.");

// Telegram is optional: without it the browser page still works, reminders do not.
const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET: hook } = process.env;
if (token || hook) {
  if (!token || !hook) fail("Set both TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET, or neither.");
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(hook)) fail("TELEGRAM_WEBHOOK_SECRET must be 16-64 characters of A-Z, a-z, 0-9, _ or -.");
  out.TELEGRAM_BOT_TOKEN = token;
  out.TELEGRAM_WEBHOOK_SECRET = hook;
}
writeFileSync(process.argv[2], JSON.stringify(out), { mode: 0o600 });
console.log(`Secrets checked. Telegram: ${token ? "configured" : "not configured (browser page only)"}.`);
