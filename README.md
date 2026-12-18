# family-bot

A private assistant for one family. The owner uploads documents (a PDF, a text file);
the family asks questions and gets answers from those documents, plus general facts such
as today's date. Two ways in, one brain:

- **A page in the browser**: questions and answers, and the owner's screen for documents.
- **Telegram** (optional): the same questions, in a private chat or the family group, plus
  reminders, including ones that repeat until someone presses Done.

It runs on free tiers only: no service here needs a payment method. When a free quota runs
out the bot goes quiet until it resets; nothing can run up a bill.

**Before uploading anything personal, read `docs/decisions.md`, "Open for the owner", item 1:**
the free Gemini tier's terms forbid personal data and allow human review of what is sent.

## How it works

```
browser ── /api/* ──┐
                    ├─▶ Worker (src/index.ts) ─▶ Durable Object "family" (src/bot.ts)
Telegram ─ webhook ─┘                             ├─ SQLite: documents, chats, sessions, history, reminders
                                                  ├─ engines (src/engine.ts): free Gemini models, tried in order
                                                  └─ alarm: answers queued questions, processes uploads, sends reminders
```

- **Documents** live in the bot's database, not in this repository. A text file is used as
  written. A PDF is rewritten once by a strong model into a fact sheet (one fact per line,
  each line naming its day and person) and then checked against the source by a second pass;
  the owner sees the sheet and the checker's notes and can correct the sheet by hand.
- **Answering**: all ready documents go into the prompt with today's weekday, date and time.
  Engines are tried in the order of `MODEL_CHAIN` (`wrangler.jsonc`); a busy or exhausted one
  is skipped. An answer from the last-resort engine carries a "please double-check" note.
- **Access**: `JOIN_CODE` lets people in (browser or Telegram); `ADMIN_CODE` makes its holder
  the owner. Both travel inside links, so nobody types them.
- Limits and timings live in `LIMITS` in `src/bot.ts`.

## Run the checks

```sh
npm ci
npm run typecheck
npm test        # runs in the Workers runtime; Telegram and the model provider are faked
```

## Deploy

Deploys happen from GitHub Actions on every push to `main`, after the tests pass.
Everything below can be done from a phone browser, and none of it asks for a payment method.

1. **Google AI Studio** (aistudio.google.com): create an API key. Keep the project on the free tier.
2. **Cloudflare**: a free account, ideally one used for nothing else. Open Workers & Pages once
   (this registers the `workers.dev` address). Create an API token from the "Edit Cloudflare Workers"
   template and note the account id.
3. **GitHub**: Settings → Environments → new environment `production`, deployment branches: `main` only.
   Add these as **environment** secrets (not repository secrets):

   | Secret | Value |
   |---|---|
   | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | from step 2 |
   | `GEMINI_API_KEY` | from step 1 |
   | `JOIN_CODE` | 16-64 random letters and digits: the family's code |
   | `ADMIN_CODE` | 16-64 random letters and digits, different from `JOIN_CODE`: the owner's code |

4. Push to `main` (or re-run the workflow). The run's summary shows the page address.
5. **Owner first**: open `https://<address>/#c=<ADMIN_CODE>`, enter your name, go to "ניהול", upload a document.
   Keep `ADMIN_CODE` to yourself and never use it in a group link: whoever holds it can change what the bot tells the family.
6. **Family**: send them `https://<address>/#c=<JOIN_CODE>`. On a phone, "Add to Home Screen" makes it an icon.

### Adding Telegram (for reminders and the family group)

1. Talk to @BotFather, `/newbot`, keep the token.
2. Add two more environment secrets: `TELEGRAM_BOT_TOKEN`, and `TELEGRAM_WEBHOOK_SECRET`
   (16-64 random letters and digits). Re-run the deploy; it registers the webhook.
3. Owner: open `https://t.me/<bot>?start=<ADMIN_CODE>` and press Start. Alerts arrive in this chat,
   and a PDF or text file sent here is added as a document.
4. Family group: open `https://t.me/<bot>?startgroup=<JOIN_CODE>` and pick the group. If a
   `/start@<bot> <code>` message stays visible in the group, delete it. Then in BotFather:
   `/setjoingroups` → Disable, so nobody can add the bot to other groups.
5. Other people's private chats: `https://t.me/<bot>?start=<JOIN_CODE>`. You are told about every join.

Local development: copy `.dev.vars.example` to `.dev.vars`, then `npm run dev`.

## Operating it

- **Stop everything now**: delete the API key in Google AI Studio (answers stop), and for Telegram,
  BotFather → `/mybots` → the bot → API Token → Revoke.
- **Who has access**: the "ניהול" screen, or `/chats` in Telegram. Disconnect there, or `/revoke <id>`
  (a revoked chat cannot rejoin with the code; `/allow <id>` lets it back). The block is per chat or
  browser: if a code itself leaked, change the secret and re-run the deploy, which also signs out
  every browser that signed in with the old code.
- **Errors**: with Telegram connected, the owner gets a message for the ones only they can fix.
  Deploy failures arrive as GitHub Actions emails. Everything else is in Cloudflare → Workers →
  family-bot → Logs (`engine_http_error` lines carry the provider's own explanation).
- **Changing models**: edit `MODEL_CHAIN` / `INGEST_CHAIN` in `wrangler.jsonc`. Model names on free
  tiers come and go; an unknown name is logged and skipped at the provider's first 404.
- **Timezone**: one for the whole bot (`TIMEZONE` in `wrangler.jsonc`).

## Decisions

See `docs/decisions.md`.
