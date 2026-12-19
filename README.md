# family-bot

A private assistant for one family. The owner adds documents (typed text, a text file);
the family asks questions and gets answers from those documents and from the clock
(today's weekday, date and time), and nothing else. Two ways in, one brain:

- **A page in the browser**: questions and answers, and the owner's screen for documents.
- **Telegram** (optional): the same questions, in a private chat or the family group, plus
  reminders, including ones that repeat until someone presses Done.

It runs on free tiers only: no service here needs a payment method. When a free quota runs
out the bot goes quiet until it resets; nothing can run up a bill.

Questions and documents are read by Cloudflare's models inside the bot's own Cloudflare account;
Cloudflare states it does not train on this content or keep it after the request.

## How it works

```
browser ── /api/* ──┐
                    ├─▶ Worker (src/index.ts) ─▶ Durable Object "family" (src/bot.ts)
Telegram ─ webhook ─┘                             ├─ SQLite: documents, chats, sessions, history, reminders
                                                  ├─ engines (src/engine.ts): Cloudflare Workers AI models, tried in order
                                                  └─ alarm: answers queued questions, processes uploads, sends reminders
```

- **Documents** live in the bot's database, not in this repository. Text the owner types,
  pastes or uploads as a file is used as written and can be edited on the page. A PDF is read into text in the
  owner's browser (no model, nothing uploaded until it is saved) and shown for checking first
  (`docs/decisions.md` D25). A PDF sent through Telegram still needs a Gemini key (D14).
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

Cloudflare builds and deploys the `main` branch by itself (Workers Builds, connected to this
repository in the Cloudflare dashboard). GitHub Actions only runs the tests. Nothing here asks
for a payment method.

One-time setup, all in the Cloudflare dashboard:

1. Workers & Pages → Create → import this repository. Deploy command `npx wrangler deploy`;
   turn preview builds off. With an empty build command every push to `main` goes live whether or
   not the tests pass (GitHub Actions reports afterwards). To make a failing build block the
   deploy, set the build command to `npm run typecheck && npm test` (Settings → Build); this has
   not been tried in Cloudflare's build environment yet.
2. In the project: Settings → Variables and Secrets → add two **secrets**:

   | Secret | Value |
   |---|---|
   | `JOIN_CODE` | random letters and digits: the family's code |
   | `ADMIN_CODE` | random letters and digits, different from `JOIN_CODE`: the owner's code |

   (`openssl rand -hex 16` prints a suitable one.) The bot refuses every sign-in until both exist,
   each is 8-64 characters with no spaces (letters, digits, punctuation), and the two differ.
   Only letters, digits, `-` and `_` work inside the invite links below; a code with other
   characters has to be typed on the page. Use random
   characters, not a word or a date: the code is the only thing between the page and the documents.
3. **Owner first**: open `https://<address>/#c=<ADMIN_CODE>`, enter your name, go to "ניהול" and add a document.
   Keep `ADMIN_CODE` to yourself and never use it in a group link: whoever holds it can change what the bot tells the family.
4. **Family**: send them `https://<address>/#c=<JOIN_CODE>`. On a phone, "Add to Home Screen" makes it an icon.

The models are Cloudflare's own (Workers AI), reached through the `ai` binding in `wrangler.jsonc`:
no key, and a free daily allowance after which the bot says so and stops answering until it returns.
A `GEMINI_API_KEY` secret (Google AI Studio, no payment method) is optional. Adding it switches
on two things: any question the first model does not answer goes to Google's free tier with
every active document in the request, and a PDF sent in the owner's Telegram chat is rewritten
into text there. The page's own PDF reading uses no model and does not change. Read
`docs/decisions.md` D8, D21 and D26, and "Open for the owner" there, before adding it.

### Adding Telegram (for reminders and the family group)

1. Talk to @BotFather, `/newbot`, keep the token.
2. Add two more secrets in the Cloudflare project: `TELEGRAM_BOT_TOKEN`, and `TELEGRAM_WEBHOOK_SECRET`
   (16-256 characters: letters, digits, `_` or `-`). Then register the webhook once, from any computer:
   `TELEGRAM_BOT_TOKEN=… TELEGRAM_WEBHOOK_SECRET=… WORKER_URL=https://<address> node scripts/telegram-setup.mjs`
   Without Node, opening this address in a browser does the same:
   `https://api.telegram.org/bot<token>/setWebhook?url=https://<address>/telegram/webhook&secret_token=<secret>&allowed_updates=["message","callback_query"]`
   Use a private window for it: the address holds the token and the secret, and an ordinary
   window keeps it in the browser's history. If it was opened in one, clear that entry, or get
   a new token (BotFather → `/mybots` → the bot → API Token → Revoke), save it and set the
   webhook again.
   The list shown after typing "/" is registered by the bot itself (D38).
3. Owner: open `https://t.me/<bot>?start=<ADMIN_CODE>` and press Start. Alerts arrive in this chat,
   and a PDF or text file sent here is added as a document.
4. Family group: add the bot to the group and send `/join` there yourself; from the owner it
   needs no code, so the family code is never written in a group (D35). The link
   `https://t.me/<bot>?startgroup=<JOIN_CODE>` also works; if a `/start@<bot> <code>` message
   stays visible in the group, delete it. Then in BotFather: `/setjoingroups` → Disable, so
   nobody can add the bot to other groups.
   Make the bot an administrator of the group, with every permission switched off (it uses none):
   Telegram passes an ordinary bot only commands and replies to its own messages, so without this
   it never sees a question, even one that mentions it (seen live, D33). In a group the bot then
   answers when mentioned or replied to. In a group kept for the bot alone, the owner can send
   `/always` there so it answers every message; `/mention` goes back (D32). The owner must not
   post as an anonymous administrator, or the command is ignored. As an administrator the bot is
   sent every message of the group; what is not addressed to it is dropped unread (D33).
5. Other people's private chats: `https://t.me/<bot>?start=<JOIN_CODE>`. You are told about every join.

Local development: copy `.dev.vars.example` to `.dev.vars`, then `npm run dev`.

## Operating it

- **Stop everything now**: in the Cloudflare project, Settings → disable the `workers.dev` address
  (or delete the two code secrets); for Telegram, BotFather → `/mybots` → the bot → API Token → Revoke.
- **Who has access**: the "ניהול" screen, or `/chats` in Telegram. Disconnect there, or `/revoke <id>`
  (a revoked chat cannot rejoin with the code; `/allow <id>` lets it back). The block is per chat or
  browser: if a code itself leaked, change the secret in the Cloudflare dashboard, which also signs out
  every browser that signed in with the old code.
- **Errors**: with Telegram connected, the owner gets a message for the ones only they can fix.
  The owner's screen lists recent events. Build failures show in the Cloudflare project's
  Deployments tab. Everything else is in its Logs (`engine_error` lines carry the model
  service's own short explanation).
- **Changing models**: edit `MODEL_CHAIN` / `INGEST_CHAIN` in `wrangler.jsonc`. Model names on free
  tiers come and go; an unknown name is logged and skipped at the provider's first 404.
- **Timezone**: one for the whole bot (`TIMEZONE` in `wrangler.jsonc`).

## Decisions

See `docs/decisions.md`.
