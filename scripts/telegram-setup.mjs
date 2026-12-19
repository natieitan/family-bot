#!/usr/bin/env node
// Points the Telegram bot at the deployed Worker and registers its command menu.
// Needs: TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, WORKER_URL (https://…workers.dev).

const { TELEGRAM_BOT_TOKEN: token, TELEGRAM_WEBHOOK_SECRET: secret, WORKER_URL: workerUrl } = process.env;
if (!token || !secret || !workerUrl) {
  console.error("Set TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET and WORKER_URL.");
  process.exit(1);
}
if (!/^[A-Za-z0-9_-]{16,256}$/.test(secret)) {
  console.error("TELEGRAM_WEBHOOK_SECRET must be 16-256 characters of A-Z, a-z, 0-9, _ or -.");
  process.exit(1);
}

async function call(method, body) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(`${method}: ${data.description}`);
  return data.result;
}

const url = `${workerUrl.replace(/\/+$/, "")}/telegram/webhook`;
await call("setWebhook", {
  url,
  secret_token: secret,
  // Only the update types the bot handles.
  allowed_updates: ["message", "callback_query"],
});
// The bot registers this list itself, with more for the owner and for group administrators
// (MENU in src/bot.ts, D38). Kept here so the menu exists before the first message; keep the two alike.
await call("setMyCommands", {
  commands: [
    { command: "help", description: "מה אפשר לשאול ולבקש" },
    { command: "reminders", description: "התזכורות הפעילות" },
    { command: "forget", description: "למחוק את היסטוריית השיחה" },
  ],
});
const me = await call("getMe", {});
const info = await call("getWebhookInfo", {});
console.log(`Bot @${me.username} now delivers to ${info.url}`);
// The invite links carry the join code, so they are not printed in CI logs.
console.log(`Owner link: https://t.me/${me.username}?start=<ADMIN_CODE>`);
console.log(`Family links: https://t.me/${me.username}?start=<JOIN_CODE> (private) and https://t.me/${me.username}?startgroup=<JOIN_CODE> (add to a group)`);
console.log(`Pending updates: ${info.pending_update_count}${info.last_error_message ? ` · last error: ${info.last_error_message}` : ""}`);
