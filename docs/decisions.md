# Decision log

One entry per decision: what was decided, why, and what it costs if it turns out wrong.
Entries marked OWNER were ruled by the owner; the rest were made while building and can be vetoed.

## D1 — Telegram first, WhatsApp later if needed (OWNER, 2026-12-18)
The official WhatsApp API cannot sit in a family group (needs a verified business account,
no joining existing groups); the unofficial route risks a banned number. Telegram bots are
free, official and work in groups.

## D2 — Cloudflare Worker + one SQLite Durable Object
Needs: a public HTTPS endpoint, a small database, something that wakes up at a reminder's
time, and a place to serve a page from. A Durable Object plus static assets gives all four
on the free plan with nothing to provision, and runs single-threaded so state needs no locking.
Cost if wrong: the logic is plain TypeScript around `Store`; moving hosts means rewriting
`src/index.ts` and the storage calls.

## D3 — Whole documents in the prompt, no retrieval
A family's documents are a few pages. They fit the context window many times over, so the
model reads all of them on every question; nothing can be missed by a search step.
Limit: 120k characters per sheet, 20 documents. Revisit if that is ever reached.

## D4 — Free engines only, behind one interface, tried in order (OWNER, 2026-12-18)
The owner will not put a payment method on any service, so that outside abuse cannot cost
money. That rules out the Claude API (no free tier) and leaves Google's free Gemini tier and
Cloudflare Workers AI. Measured on 2026-12-18 with the owner's Gemini access:
- Small model (Flash-Lite): answers in a second, always available, but mixed up days and
  details: 3 of 10 wrong on a dense trip plan, 1 of 12 on a one-page family routine.
- Stronger models (3.5 Flash, 4 Hydrogen): the answers they gave were right, but on the free
  tier half the requests failed or timed out.
So: `MODEL_CHAIN` lists the stronger models first and the small one last as a marked last
resort; `src/engine.ts` skips whatever is busy. The owner accepted answers taking up to half
a minute. Workers AI is not wired in yet: it could not be tested without the owner's
Cloudflare token; the engine interface takes it as one more adapter.
Cost if wrong: on a bad day most answers come from the small model, with the note attached.

## D5 — Two codes: one for the family, one for the owner
A bot's username and a page's address are public, so anyone can reach them. `JOIN_CODE` lets a
chat or a browser in; `ADMIN_CODE` makes its holder the owner (documents, who is connected,
alerts). Both are 16+ random characters carried inside links. Wrong codes get no reply in
Telegram and one neutral answer on the page; five tries an hour per chat or address; many
attempts alert the owner but lock nothing. Revoking bars that chat from rejoining.
This replaced "the first private chat to join is the owner", which a stranger with the family
code could have won.
Known gap: access does not expire, and a leaked code needs a redeploy to change.

## D6 — Reminders are created by asking, confirmed by a button (Telegram only)
The model turns "remind us at 17:30" into a stored reminder through a tool; the bot code
validates and schedules it, and refuses an identical one so a retry, or a second engine redoing
the question, cannot double a dose. A reminder that needs confirmation carries a Done button and
is repeated every 10 minutes, three times, then reported as unconfirmed to the chat and to the
owner. Pressing Done marks every copy. A failed send is retried with growing gaps for six hours.
A reminder found more than six hours late is reported as missed, not sent as if on time.
The browser page has no reminders: a page cannot reliably push a message to a phone.

## D7 — Plain text messages
No Markdown or HTML parse mode in Telegram, and the page writes text nodes only: nothing from a
document or a model is ever interpreted as markup.

## D8 — Privacy defaults
Documents are stored in the bot's database, not in git. Conversation history is kept seven days
and only the last twelve messages of the last twelve hours go to the model. Logs carry ids,
counts and provider error text, never questions, answers or document content. Everything the
bot reads does pass through Cloudflare and Google (and Telegram, for that channel).
**Google's free tier is the wrong home for personal documents.** Its terms, read on 2026-12-18,
say of the unpaid service: do not submit sensitive, confidential or personal information; content
is used to improve Google's products; human reviewers may read inputs and outputs. See "Open for
the owner", item 1: this blocks uploading real family documents until the owner rules.

## D9 — Ceilings
Forty questions an hour per chat or browser session and three hundred a day in total, counted
apart from the history so `/forget` cannot reset them. At most four model calls per question
and per engine. The provider's free quota is the outer wall.

## D10 — Documents are uploaded, rewritten once, checked, and editable (OWNER asked, 2026-12-18)
The owner wants to hand over facts as a PDF. A PDF goes once to the strongest available engine
(`INGEST_CHAIN`), which rewrites it as a fact sheet built to stop the mistake the small model
makes: one fact per line, each line naming its day and person. A trial on 2026-12-18 showed why
this needs a guard: a mid-size model turned "a table for two hours" into "a table was booked".
So a second pass compares the sheet with the source and its notes are shown to the owner, who
can edit the sheet directly. Text files skip all of this and are used as written.
Cost if wrong: a bent fact in a sheet is answered with confidence. The checker and the owner's
read-through are the defence; the original file is not kept, so a redo means uploading again.

## D11 — Questions are answered from a queue, not inside the webhook call
Free engines can take a minute; Telegram waits far less. A question is written to an inbox and
answered from the object's alarm, which may run for minutes, with "typing…" kept alive. The
browser simply waits on its own request. A question is counted against the limits when it is
queued, and a chat may have three waiting. Each question is attempted once: one taken from the
inbox at the moment of a deploy or an eviction is lost without a reply.

## D12 — A browser page as the first channel (OWNER asked, 2026-12-18)
The page needs no Telegram account, so the family can try the bot with one link, and the
owner's document screen is far easier there than as chat commands. Telegram stays for what a
page cannot do: reminders and the family group. Telegram is optional at deploy time.

## Review record
2026-12-18, first build (commits up to 03ed776): reviewed by the owner's `ciso` persona (three
rounds, final PASS) and `reviewer-critic` (one round). See git history for what each round fixed.
2026-12-18, the rework for D4, D10, D11, D12 (commit da84abe): `ciso`, PASS WITH FIXES on the code.
Fixed from it: a burst of Telegram questions passing the hourly and daily limits; the owner code
taking over silently (now always alerted, and the previous owner is told); sessions surviving a
changed code (a session now dies with its code); successful sign-ins locking out a shared address;
unbounded sessions and sign-in alerts; unchecked Telegram file size; cookie hardening; a cap on
total document size; the owner's screen showing recent events when Telegram is not connected.
Its HIGH finding is not a code fix but the data-terms question in "Open for the owner", item 1.

## Not done
- Workers AI as an engine (needs the owner's Cloudflare token to test).
- Private access only while the person is a member of the family group.
- An escalation chat for unconfirmed medicine reminders.
- Scanned PDFs: nothing here does OCR beyond what the model itself reads from the pages.

## Open for the owner
1. **Which model service may read the family's documents?** Google's free Gemini tier forbids
   personal data and allows human review (D8). Options: A) Cloudflare Workers AI as the main
   engine: free, no card, and Cloudflare states it does not train on customer content or keep it
   after the request; answer quality in Hebrew is untested and whether the free plan differs is
   unconfirmed. B) Keep free Gemini for documents with nothing personal in them only. C) A paid
   tier with a hard prepaid cap, which the owner has ruled out so far.
   Recommendation: A, tested first with the owner's Cloudflare token; B until then.
   Blocked until ruled: uploading any real family document, above all the children's.
2. **Repository.** The code needs its own private GitHub repository; this session cannot create
   one. Until it is pushed, the work exists only in a temporary cloud container.
3. **Accounts and keys.** A Cloudflare API token + account id (README, Deploy), a Google AI Studio
   key if Gemini stays, and for Telegram later a BotFather token.
