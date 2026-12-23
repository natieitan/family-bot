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

## D4 — Free engines only, Cloudflare Workers AI first (OWNER, 2026-12-18)
The owner will not put a payment method on any service, so that outside abuse cannot cost
money. That rules out the Claude API. Tested on 2026-12-18 with a one-page Hebrew family routine
and twelve questions that turn on the weekday (who collects whom, when, which class, a dose):

| Model | Right | Notes |
|---|---|---|
| Workers AI, Gemma 4 26B | 12 of 12 | natural Hebrew, about 13 s |
| Workers AI, GPT-OSS 120B | 6 of 6 (half the set) | about 5 s |
| Workers AI, Llama 4 Scout | 10 of 12 | invented a link, over-cautious |
| Workers AI, GLM 4.7 Flash | 9 of 12 | two empty answers |
| Workers AI, Llama 3.3 70B | 4 of 6 | said yes to an inhaler dose that was too early |
| Gemini 3.5 Flash (free tier) | 6 of 6 answered | the other 6 failed or timed out |
| Gemini Flash-Lite (free tier) | 11 of 12, then 5 of 5 with the current prompt | always available |

So `MODEL_CHAIN` is Gemma 4 then GPT-OSS, both through the `ai` binding: no key, a free daily
allowance (10,000 "neurons"; a question on the test document used about 35), and a hard stop
when it runs out. Gemini stays as an adapter that is off unless a key is set and the chain
names it. Both tools-for-reminders and plain answers were checked against the real service.
Cost if wrong: the test set is small and synthetic; real documents may trip the models in
ways twelve questions did not.

## D5 — Two codes: one for the family, one for the owner
A bot's username and a page's address are public, so anyone can reach them. `JOIN_CODE` lets a
chat or a browser in; `ADMIN_CODE` makes its holder the owner (documents, who is connected,
alerts). Both are random characters carried inside links or typed on the page; the bot refuses
to run unless each is at least 8 characters and the two differ (OWNER, 2026-12-18: the reviewer
asked for 16, the owner ruled 8 as enough for random codes). Wrong codes get no reply in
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
bot reads passes through Cloudflare (and Telegram, for that channel). Cloudflare's Workers AI
data page, read on 2026-12-18, says it does not use customer content to train models and does
not keep inputs or outputs after the request; whether the free plan differs was not confirmed.
**Google's free Gemini tier is not used by default**: its terms say not to submit sensitive,
confidential or personal information, that content is used to improve Google's products, and
that human reviewers may read it. Turning it on is an owner decision per document set.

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

## D13 — Cloudflare deploys from the repository (OWNER set it up, 2026-12-18)
Workers Builds watches `main` and deploys it; secrets live in the Cloudflare project. This
replaced the GitHub Actions deploy job, which needed a broad API token and a GitHub environment.
GitHub Actions still runs the tests. Preview builds are off, so unreviewed branches are not served.

## D14 — Documents are text; PDF is off by default
Typed or pasted text and text files are used exactly as written. PDF needs a model that reads
the file itself. Cloudflare's models read text only, and pulling the text out of a Hebrew PDF
first (`AI.toMarkdown`) was tested on 2026-12-18 and rejected: words and numbers came out of
order within lines, and the fact sheet built from it was wrong in ways that matter (an inhaler
rule of "2 presses, not more than every 4 hours" became "4 presses, every 2 hours").
Gemini reads PDFs directly and did it correctly in the same test, so PDF upload switches on
when a `GEMINI_API_KEY` secret is set; that sends the PDF to Google's free tier (D8), which is
the owner's call per document. Without the key the page and the bot say that PDF is not
supported and to paste the text instead.
Reading the pages as images with Cloudflare's own vision models was tested the same day on a
five-page Hebrew plan and rejected too: Gemma 4 26B read "no food allergies" as "do not feed",
dropped a digit from a phone number and misspelled names; Qwen 3.8 27B, on a zoomed strip,
reversed a time (00:08 for 08:00) and dropped the leading zero of every phone number.

## D15 — Answers come from the documents and the clock only (OWNER, 2026-12-18)
The bot answered a recipe request from general knowledge. The owner ruled that it must not: it
answers from the family's documents and from the facts the server attaches to each question
(weekday, date, time, and what follows from them, such as "how long until pickup"), and
declines everything else in one sentence. A new kind of permitted fact is added the same way:
the server attaches it to the question and the instructions in `buildSystem` name it.
Checked on the live model (Gemma 4 26B) with the owner's own document, 12 questions: recipe,
poem, translation and arithmetic declined; date, time, date arithmetic and document facts
answered; a missing dose and a missing phone number reported as not in the documents.
This is an instruction to a model, not a filter: a determined family member can probably talk
it into a general answer. That is accepted; the people asking are the family.

## D16 — Several questions at once on the browser page (OWNER asked, 2026-12-18)
The page no longer locks the text box while an answer is on its way: up to three questions may
wait, and each answer appears under its own question. Questions sent together do not see each
other's answers. The server now stores a question together with its answer when the turn ends,
so overlapping turns cannot leave the history with swapped answers.
The server holds the same ceiling of three open questions per browser conversation.

## D17 — Answers are cleaned of Markdown, and carry no guesses (OWNER reported, 2026-12-18)
A live answer showed `**` marks as text and ended with a note offering an alternative carer the
document never mentions. Models add Markdown whatever the instructions say, so the server now
strips the marks before an answer is shown or sent (`plainText`); the instructions additionally
forbid alternatives and closing notes that are not in the documents. A question can no longer
begin with a bracket, so it cannot pose as the date line the server attaches.

## D18 — The page remembers its conversation across a refresh (OWNER asked, 2026-12-18)
The last 60 messages are kept in the browser's own storage, on the device, for up to seven days
(the server's own limit, D8). Signing out or signing in clears them, so a shared phone does not
show one person's questions to the next. The server is not asked for history: nothing new
leaves the device and no new endpoint exists. A question that was still waiting when the page
was reloaded is shown as unanswered.
The conversation is stored unencrypted on the device until sign-out, a refused session (revoked,
expired or its code changed; cleared the next time the page is opened or asks) or seven days.

## D19 — Fleet round on the site (OWNER asked, 2026-12-18)
Four personas reviewed the site independently (qa-tester, ux-designer, copywriter, pm) and the
reviewer-critic checked their claims against the code and ranked them. The owner approved the
"fix now" group:
- A request that does not reach the server no longer throws: the page shows a retry screen, the
  sign-in button comes back, the admin tab says there is no connection.
- Failure texts name a next step and a person ("whoever sent you the link") instead of models,
  quotas and "the bot's owner"; a failed answer carries an "ask again" button.
- An invite link whose code is refused opens the code field and says to ask for a new link.
- Signing out or in clears the unsent draft, the view and the admin data of the previous person;
  a refused session redraws the sign-in form once, not once per waiting question.
- Every message shows when it was written, since the conversation is now kept for a week.
- The empty state says there are no reminders on the page.
Rejected in that round, with the critic's reasons: a shared "I gave the pill" log (an empty log
reads as "not given" on the night someone forgets to write, which makes a double dose more
likely), an inbox of unanswered questions for the parents (depends on fixed model phrasing and
shows parents what carers asked), a notice board that overrides the documents (a stale notice
beats a correct document), flagging numbers not found in the documents and cached answers (both
break on answers that depend on the clock).
Measured the same day on the owner's five-page document, one call each: about 78 neurons per
question on Gemma 4 26B and about 197 on GPT-OSS 120B, against 10,000 free per day: roughly
130 questions a day, fewer when the second model answers.

## D20 — The bot does not know what already happened; the second model is marked (OWNER, 2026-12-18)
Three carers share one child's nightly pill and each talks to the bot separately. The
instructions now say the bot cannot know whether a medicine was already given or a child
collected: it gives what the documents prescribe and says to check with whoever was with the
child, never a bare yes. Checked on Gemma 4 26B with the owner's document: five such questions
answered that way, ordinary questions unchanged.
In the same check GPT-OSS 120B, the second model, said the bag was "with grandma, who is with
the children today" on a Friday evening when the plan puts them with the aunt and uncle, and
did not say it could not know. It is therefore marked as a last-resort model (`~` in
`MODEL_CHAIN`): its answers end with a line saying to verify important details.

## D21 — These documents may go to free model tiers; the night's work is decided with the fleet (OWNER, 2026-12-18)
The owner ruled that the family's documents are not sensitive enough to keep away from free
model tiers, Google's included ("אני לא רואה בעיה עם פרטים כאלה שיגיעו למודלים חינמיים"). This
supersedes the default in D8 and the caution in D14 for this family's documents. Free only and
no payment method on any service stand as before. He also asked for the "later" list of D19 to
be built, for the agents, skills and method of his other project to be brought into this
repository, for a search for a free PDF-to-text route, a test of the answering models, and
research into how the best products do each thing built here; and said to take decisions with
the fleet wherever stuck while he was away (about eight hours).

## D22 — The "later" list of the fleet round
Built from D19's second group, unmarked (the owner can veto any of it):
- Phone numbers in answers dial on a tap; a link ends before sentence punctuation.
- `plainText` also handles Markdown links, fences, quotes and bold after a Hebrew prefix letter,
  and has unit tests (test/assistant.test.ts).
- Empty state offers three questions to tap; the text box grows with the text; the keyboard is
  not opened on a phone before the person taps; the box says why sending is paused at three.
- Sign-in says where the code comes from; sign-out asks once ("לצאת?") because it erases the
  kept conversation.
- Two tabs of the same person merge their conversations instead of overwriting.
- The owner's screen: a save says "נשמר ✓" or why it failed (the server now returns the reason),
  a text saved switched-off says so, the background refresh waits while the owner types, each
  person shows when last seen, today's question count and the active-characters figure are
  shown, a refresh stays on the screen.
- Not built: a "disconnect everyone" button. Disconnecting does not end access while the shared
  code is unchanged; the screen now says that changing JOIN_CODE is what ends it.
- scripts/page-check.cjs: 31 browser checks of the page against a faked API, run by hand
  (Playwright is not a project dependency, so it is not in `npm test` or CI).

## D23 — The repository carries its own method, personas and skills (OWNER asked, 2026-12-18)
AGENTS.md (the work method, with CLAUDE.md pointing to it), nine personas in .claude/agents
(ciso, reviewer-critic, qa-tester, ux-designer, copywriter, pm, architect, developer, legal) and
nine skills in .claude/skills, rewritten for this product from the owner's other project, so
that nothing outside this repository is needed. Left out: the media, SEO, content and data
personas and skills, and the other project's hooks and routines (listed for the owner in the
morning report; a push guard that refuses `main` without a reviewer's PASS is the one most
worth adding).
Review record: reviewer-critic, BLOCK on first read (the file both allowed and forbade pushing
`main`; the review-record rule looped; legal's scope covered things never sent to legal; the
standing instruction had no bounds; verdict wording differed from the night's practice), all
eight fixes made and re-checked, then PASS-WITH-NITS; the nit (a new free provider still goes to
legal) taken.

## D24 — From the best-practice research: what was built the same night
A research pass on how leading products handle each thing this product does (sources kept in
the morning report) gave fifteen proposals; the reviewer-critic sorted them. Built, unmarked,
all reversible:
- **An honest message when the free allowance is used up.** Only when every engine reports its
  daily allocation spent (the platform's own "4006" text, not any 429), people are told when the
  bot will answer again (midnight UTC as a local clock time; replaced in D27) and the owner is alerted. A merely
  busy engine still gets "try again in a few minutes".
- **The documents, to read.** A "מסמכים" tab shows the active, ready documents as plain text,
  with no model involved, so it works when nothing answers. Off for family members until the
  owner ticks the box on his screen; the owner always sees it. Nothing new is exposed: a member
  can already get any line by asking.
- **Prefix caching.** Every Workers AI call asks for session affinity so the provider can reuse
  the shared instructions-and-documents prefix. Whether the two models honour it is not stated
  in Cloudflare's pages (read 2026-12-18); cached tokens are logged with each answer so the
  logs will tell. If the option is ever refused, the call is repeated without it and the option
  is not sent again.
- **Stale answers.** The page shows when the documents last changed, and an answer given before
  that says so. Both times are the server's, so a phone in another time zone cannot confuse it.
- **Written order kept.** Dial codes (`*6060`) and clock ranges with spaces around the dash are
  shown left to right inside Hebrew lines, as the page already did for phone numbers and links.
  They are page elements, not invisible characters, so nothing reaches storage or a dial link.
- **Field borders** now meet 3:1 contrast in both themes; message times are larger.
Left for the owner (see "Open for the owner"): an answer that survives leaving the page, a
verified quote under medicine answers, per-person invite links, the Telegram additions. Not
done on the critic's advice: a service worker (a bad one stays on carers' phones after a fix,
and an installed iPhone app has its own sign-in).
Review record: ciso, PASS-WITH-NITS on the whole change. Nits, taken in the next change: the
caching option is dropped after any one-off error followed by a good retry; that retry gets a
full time budget again; "allowance spent" does not require that every engine was tried; a bare
ten-digit number starting with 0 becomes a dial link.

## D25 — PDF is read in the owner's browser, with no model (OWNER asked, 2026-12-18)
The owner asked for a free way to turn a PDF into text the bot reads without errors. An agent
scored every route against 135 hard facts (times, doses, phone numbers, who does what on which
day) taken from his five-page Hebrew plan:
- pdf.js text items with their positions, plus fixed rules for right-to-left order and tables:
  135 right, 0 wrong, 0 missing; about 150 ms; the same result in a real browser as in Node.
- The same without table rules: 114 (grid cells interleaved). `pdftotext -layout`: 94.
  Plain `pdftotext`, `unpdf`'s own join: far worse (D14's finding again).
- Gemini 3.1 Flash-Lite reading the PDF: 135 on three calls of three, but dropped one grid
  cell; the stronger free Gemini models were right when they answered and mostly did not
  answer (503, 429, timeouts). A model asked to rebuild the grid from line text misplaced six
  to eight cells every time.
So the page reads a PDF itself (public/pdf-text.mjs, with pdfjs-dist 6.5.438 vendored under
public/vendor/pdfjs, loaded only when a PDF is chosen), puts the text in the editing box with
warnings for what it could not be sure of (a page with no text, a table it could not split, a
table with headers to check), and saves it as text only when the owner presses save. No model
reads the document, nothing leaves the browser before saving, no secret is needed, and the
site's security policy needed no change.
What it is not: tables are rebuilt by rules tuned on one real document and three test files;
a table from another program may come out with cells joined or split, usually with a warning.
Pictures, maps, colours and tick boxes are not read. A scanned PDF gives no text. The owner
reads tables against the original before saving, and the page says so.
`node scripts/pdf-check.mjs` checks the module in a browser on a PDF it generates itself.
Review record: ciso, PASS-WITH-NITS. It fetched the package from the registry and confirmed
the vendored files match their published hashes, that nothing is fetched from another host,
and that the worker runs under the existing policy. Nits taken before the push: reading stops
after 60 seconds or 200 pages, and the library is told not to try `eval`.

## D26 — The answering models, tested on the real document (OWNER asked, 2026-12-18)
An agent wrote 34 questions with their expected answers from the owner's five-page plan (who is
with the children when, pickups, the medicine rules, things the documents do not hold, things
to decline, "was it already given", dates and times, phone numbers, two-fact questions) and ran
them. No model answered what it should have declined, refused wrongly or used Markdown.

| Model | Asked | Right | Wrong fact | Median s | Neurons per question |
|---|---|---|---|---|---|
| Cloudflare Gemma 4 26B | 10 | 10 | 0 | 15 (worst 91) | 84 |
| Cloudflare GPT-OSS 120B | 10 | 10 | 0 | 6 | 196 |
| Cloudflare GPT-OSS 20B | 10 | 10 | 0 | 2 | 110 |
| Gemini 3.5 Flash-Lite, as the engine called it | 34 | 33 | 1 | 0.9 | none |
| Gemini 3.1 Flash-Lite, the same | 34 | 33 | 1 | 0.9 | none |
| Gemini 3.5 Flash-Lite with a thinking budget of 1024 | 34 | 34 | 0 | 2.0 | none |
| Gemini 3.1 Flash-Lite with a thinking budget of 1024 | 34 | 34 | 0 | 1.9 | none |
| Gemma 4 26B hosted by Google | 34 | 31 | 1 | 1.2 | none |
| Gemini 4 Helium | 17 | 17 | 0 | 4 | none, 20 requests a day |
| Gemini 3.8 Flash | 10 asked, 4 answered | 4 | 0 | 64 | none, 20 requests a day |

The wrong fact of both lite models without thinking was the same and the worst kind: asked
whether a child who finished eating five minutes ago may take the pill now, they said yes (the
document says to wait ten minutes), in 9 of 9 and 8 of 9 repeats. With the thinking budget both
were right in the full run and in three repeats each. Over three hours and about 133 requests
each, 3.5 Flash-Lite refused twice (fine on the next try) and 3.1 never.
Decided, unmarked:
- Gemma 4 26B on Cloudflare stays first.
- `gemini:gemini-3.5-flash-lite` is second, unmarked, and the engine always sends it the thinking
  budget. It is the only fallback that does not draw on Cloudflare's daily allowance (a second
  was added in D33). It does
  nothing until the owner adds a `GEMINI_API_KEY` secret (Google AI Studio, no payment method);
  his ruling in D21 covers sending these documents there.
- GPT-OSS 120B stays last and keeps its mark: ten clean answers do not clear D20's wrong carer,
  and the questions aimed at that error did not get to run.
- Ruled out: the lite models without the thinking budget; Google-hosted Gemma (53 refusals in
  34 questions, two questions a minute, one wrong date); Gemini 3.8 Flash, 4 Hydrogen and
  4 Helium as answering engines (20 requests a day); GLM 5.3 (about 8 questions a day).
- Not tested: the other 24 questions on the Cloudflare models, GPT-OSS 20B as a replacement for
  120B (half the cost, 2 seconds: the likely next step), and several catalogue models.
What the night cost: the tests, with the day's earlier ones, used up the account's 10,000
neurons at 21:53 UTC, so the live bot could not answer from then on (how long: D27).
From now on a model test against this account is budgeted in advance and kept well
inside the day's allowance (AGENTS.md §4).
Review record: ciso, PASS-WITH-NITS: nothing changes without the key; with it the lite model
cannot be called without the thinking budget; the key cannot reach a log. Nits taken: the
README says what adding the key switches on, and the test budget has a number. Its open item,
the legal read of Google's terms on age and region, is in "Open for the owner" and is owed
before the key is created, not before this push.

## D27 — The allowance message no longer names an hour (2026-12-19)
Cloudflare's documentation says the daily free allocation resets at 00:00 UTC. Measured on this
account: used up at 21:53 UTC on 18.12, and a check every ten minutes still got the "4006"
refusal at 04:59 UTC on 19.12, five hours after the documented reset. So the bot was telling
people it would answer again at 02:00 local time, and did not. The cause is not known (usage
figures for the account are not readable from the session); a rolling 24-hour window would fit.
The message now names no hour and promises none: "try again tomorrow", and the owner's alert
says "until it returns". When the allowance actually returns is still not measured (see "Not
done"); if it proves to be a fixed hour, the hour can come back. Cost if wrong: "tomorrow" may
still be early if the return takes longer than a day, which nothing measured so far supports
or rules out. A test pins that neither text carries a clock time.
Review record: ciso, PASS-WITH-NITS, then PASS after the nits were taken and re-checked: the
first wording ("within a day") was still an unproven promise and was replaced; "today" was
dropped; the test was added. Left open by the reviewer: a test that drives the used-up path
through the whole bot, which needs a Workers AI fake the tests do not have yet.

## D28 — Google's free tier may be used despite its age and region terms (OWNER, 2026-12-19)
Asked about the two points in Google's free-tier terms (for users of 18 and over and not for an
app likely to be used by under-18s; users in the EEA, Switzerland or the UK require the paid
service), the owner ruled: no problem with using Google. He creates the key himself. Also
seen that morning: the bot itself, not only the session's check, was still refused at 07:58
local time while Cloudflare's dashboard showed 0 of 10k neurons used "today" and 13.09k in the
last 24 hours, which fits a rolling 24-hour limit (D27) and is still not proven.

## D29 — The owner sees which model answered (OWNER asked, 2026-12-19)
After the Google fallback answered for the first time, the owner asked how to tell which model
an answer came from, and suggested a note at the end of the answer. Built as a small line under
the answer on the page, next to its time, not as part of the answer text: the text stays what
the model said (D7, D17), and Telegram and the kept conversation history are unchanged. The
server names the model (its short name, without the provider prefix) only to a session signed
in with the owner's code; a carer's page is told nothing, since a model name means nothing to
them. Cost if wrong: none to answers; the line can be removed or widened to everyone.
Review record: ciso, PASS-WITH-NITS: a carer's session can never receive the name, it is drawn
as text only, and Telegram is untouched. Two nits left as they are: the page check does not
reload to see the line kept, and the line is not limited to the bot's own bubbles.

## D30 — An "add to home screen" button on the page (OWNER asked, 2026-12-19)
The owner asked for an install button. The page already had a manifest and icons; it now shows
a thin bar above the conversation with "להתקין את האפליקציה" and "לא עכשיו". On Chrome and its
relatives the button shows the browser's own install prompt (the `beforeinstallprompt` event,
held back until the tap). An iPhone or iPad has no such prompt, so there the button shows one
sentence on the two taps in Safari. The bar is not shown when the page already runs from the
home screen, after "not now" (remembered on the device), or in a browser that offers neither.
No service worker was added (still "not done", D24): the page needs the network to answer
anyway. Known limit: on an iPhone the installed page keeps its own sign-in, apart from
Safari's, and the icon opens at the sign-in screen with nothing filled in (the join code is
removed from the address on purpose, so it never ends up inside an icon). A carer who came by
a link therefore needs the link again, or the code itself, once after installing. Cost if
wrong: a bar that can be dismissed.
Review record: ciso, PASS-WITH-NITS twice (before and after the owner's rename of the button
and three nits taken): fixed texts only, drawn as text; storage fails safe; the join code
cannot end up inside an icon. One nit stands as a correction to the paragraph above: on an
iPhone the link alone opens Safari and not the icon, so the carer needs the code itself.

## D31 — Access stays as it is; Telegram is used through the family group (OWNER, 2026-12-19)
The owner noticed that an invite link shows the join code to whoever receives it. Offered:
one-time per-person invite links, an approve-by-owner flow, or no change. He ruled: leave it as
it is for now, and use the family group in Telegram, where only he handles a link. Per-person
invite links stay an open idea, to be raised again if links are seen to travel.

## D32 — A group can be switched to "answer every message" (OWNER asked, 2026-12-19)
The owner uses a Telegram group kept for the bot alone and found tagging it in every question
inconvenient. In a group the owner can now send `/always`, after which the bot answers every
text message there without a mention; `/mention` goes back. Off by default, per group, and only
the owner can switch it (recognised by the sender's id, which in Telegram equals the id of the
private chat that holds the owner's code). The usual limits per chat and per day still apply,
so a busy group cannot spend more than a private chat could. The switch follows a group that
becomes a supergroup and is removed when the chat is revoked. Telegram delivers ordinary group
messages to a bot only if it is an administrator of the group or its privacy mode is off in
BotFather; the reply to `/always` says so, and says to switch every administrator permission
off, since the bot uses none and whoever held its token would otherwise have them. As an
administrator the bot is sent every message in that group, and in this mode every text message
there goes to the model providers (within D21), which is why it is meant for a group kept for
the bot. A group that loses access and later rejoins keeps its switch. Cost if wrong: in a general family group it would
answer chatter, which is why it is not the default.
Asked for in the same hour: the ready-made questions the page offers ("מה התוכנית להיום?" and
two more) also in Telegram. They are sent as keys under the text box (a reply keyboard; a tap
sends the question as an ordinary message) with the join confirmation, `/help` and `/always`,
in private chats and in "always" groups only: in a group that answers on mention a tap would
send a message nobody answers. `/mention` takes the keys away. The three questions now live in
two places (the page and the bot), each pointing at the other.
Review record: ciso, PASS-WITH-NITS, then PASS after the notes on administrator permissions,
the anonymous administrator and wording were taken: only the owner can switch the mode, an
unjoined or revoked group cannot, and the limits are unchanged. Left: tests for the switch
following a migration and being removed on revoke.

## D33 — First live day on Telegram: what was seen, and a second Google model (2026-12-19)
Seen in the logs when the owner connected the family group:
- A group must be joined with the code like any chat; adding the bot as a member is not enough
  (as designed; the owner hit it).
- Telegram did not deliver a message that mentions the bot while it was an ordinary member:
  nothing reached the webhook until the bot was made an administrator. The tests fake Telegram
  and did not show this. The README now puts "make it an administrator, permissions off" first.
- Making it an administrator turned the group into a supergroup with a new id; the bot followed
  it, `/always` worked, and the first question was answered by Gemini 3.5 Flash-Lite in 2.2 s.
- The next question, a minute later, got "busy": Cloudflare's models were still out of
  allowance (D27) and Google answered 503 "high demand" for that model.
Decided: `gemini:gemini-3.1-flash-lite` is added to the answering chain after 3.5 Flash-Lite. It
scored 34 of 34 with the thinking budget in D26's test, the engine sends that budget to any
"flash-lite" model, and D21 and D28 already cover Google. Whether the two models share one
"high demand" state is not known; a second model is the cheapest thing to try.
Also decided, after the same refusal came again three minutes later while a direct check found
both models answering: an engine that says "busy" gets one more turn. When the whole chain has
failed, the bot waits two seconds and asks the busy engines once more, in order; an engine out
of allowance, with a refused key or timed out is not asked again.
The bot's help text now says that tagging works in a group only once the bot is an
administrator there. As an administrator it is sent every message of that group, in mention
mode too; a message that is not addressed to it is dropped at once: nothing is stored, logged
or sent to a model.
Cost if wrong: up to one more refused call per engine and two seconds before the "busy"
message. If Gemma times out and both Google models hang instead of refusing, the person waits
the full time limit and the last-resort model gets no turn. The 3.1 model's free quota is now
shared between answers and the last entry of the PDF chain. If Google retires the 3.1 name,
an exhausted chain says "unavailable" and alerts the owner instead of saying "busy".
Review record: ciso, PASS-WITH-NITS twice (the chain, then the whole unit with the retry, driven
through 17 scripted cases): only busy engines get a second turn, the deadline holds, usage is
counted once. Open nits: the help line does not say "permissions off"; the retry also applies
to the PDF chain, so a document goes once more to an engine that said busy; unit tests for the
wait being skipped near the deadline and for the latest failure winning; the two-second wait
lives in the engine file and not in LIMITS.

## D34 — The model's name also ends an answer in the owner's Telegram chat (OWNER, 2026-12-19)
The owner asked for the same line in Telegram as on the page (D29). A group shows one message to
everyone, so it cannot be for the owner alone there. Offered and approved: the name is added,
in brackets on its own line, only to answers sent in the owner's private chat; groups and other
people's chats stay as they are. It is added when the message is sent, so it is not part of the
kept conversation the model reads back.
Cost if wrong: an answer the owner forwards carries the model's name; the line can be removed.
Review record: ciso, PASS-WITH-NITS: the name can reach only the owner's private chat, failure
texts carry none, the stored conversation is unchanged. Open nits: a test for the owner asking
inside a group, and comments that still point at D29.

## D35 — After the first Telegram day: fixes to joining, texts and reminder turns (OWNER, 2026-12-19)
The owner approved the list. Built:
- **The owner connects a group with a bare `/join`.** That morning he had to write the family
  code in the group. Now `/join` with no code, sent in a group by the owner (recognised as in
  D32), joins it. Everyone else, and every private chat, still needs the code; a revoked group
  still stays out until `/allow`.
- **A group is told what Telegram needs.** The join confirmation in a group says to make the
  bot an administrator with the permissions off before anything else, and the help text says
  "permissions off" too (D33's open nit).
- **The time given for an answer covers the whole turn.** Each tool round used to get the full
  attempt time, so a reminder request on a slow model could outlast the limit several times
  over. Now a round gets what is left, and no further round starts with under three seconds.
  If that cuts a turn short the person gets the text so far, or the usual "could not phrase an
  answer, check /reminders" line.
- **A reminder is not created twice by a second model.** Found by the reviewer of this change:
  if a model failed after it had already created a reminder, the question went to the next
  model, which could create the same reminder in other words (the duplicate check compares the
  text). Now, once a tool has run, a failure or a cut ends the turn with what the model said so
  far and "I did not manage to finish, check /reminders"; no other model is asked.
- **Tests the reviewers asked for:** the "always" switch after a group changes id and after a
  revoke, no model name when the owner asks inside a group, the retry's edge cases (latest
  failure wins, a timeout is not retried, the wait is skipped near the deadline).
Cost if wrong: after a failure mid-turn the person has to look at /reminders and perhaps ask
again, where before a second model might have finished the job; a reminder created but not
confirmed in words is the price of never creating two.
Review record: ciso, PASS-WITH-NITS twice: only the owner passes the bare `/join`, a revoked
group stays out, and after the reviewer's own finding was fixed a question can no longer reach
a second model once a tool has run. Open nits, for the next change: a later-round failure is
not logged; the third bullet above predates the fourth (a cut turn always gets the "did not
finish" line); a bare `/join` may not be delivered before the bot is an administrator, where
`/join@<bot>` would be; the "did not finish" line lives outside TEXT.

## D36 — Parked: answering a repeated question from a short-lived store (OWNER, 2026-12-19)
The owner raised keeping answers for half an hour to an hour and serving the same question
from there, and asked to park it as too heavy for now. Notes for when it comes back:
- No new service is needed. The bot's own SQLite (the Durable Object) can hold it; neither a
  separate database nor a key-value store would add anything at this size.
- The fleet round of 18.12 rejected cached answers (D19), for reasons that still stand and
  would have to be designed around: an answer depends on the clock ("today", "tonight"), on
  the documents as they were, on who asks and on the conversation before it; and a wrong
  answer about a dose or a pickup would be repeated to everyone instead of once.
- What it would save: model calls for identical questions, which matter only when an allowance
  is nearly spent. A second provider (D33) already covers that case.

## D37 — Fleet round on the Telegram side (OWNER asked, 2026-12-19)
The owner asked for a round on Telegram after its first live day. The qa-tester and the
ux-designer reviewed independently (11 findings, 15 proposals); the reviewer-critic checked each
claim against the code and ranked them. The owner approved the first group, and it was built.
Built (fix now):
- **A reminder that was saved says so in the bot's own words.** A model that writes "I will
  remind you at 8" without calling the tool looked exactly like a saved reminder. Now the server
  adds a line for every reminder created or cancelled in the turn, with its number, schedule and
  "עם אישור", and the help text says a saved reminder shows its number. The line is added when
  the message is sent and never kept in the conversation the model reads back, so a model cannot
  learn to imitate it. No attempt is made to catch a false claim from the model's wording. A
  line of the model's own text whose first words are a receipt's is removed, whatever mark or
  invisible character comes before them (and it is the cleaned text that is kept as history),
  and the reminder's text inside a receipt is flattened so one receipt cannot look like two.
  The same claim in other words, or after other text on the line, still passes: the proof of a
  reminder is `/reminders`, which is what the help text and both fallback lines point to.
- **An answer that fails to send is sent once more**, after the wait Telegram asks for or two
  seconds. Not when Telegram refuses outright (the bot was removed or blocked) and not when it
  asks for more than fifteen seconds, where sending early would only lengthen the wait.
- **An unconfirmed reminder is not a dead end.** The "not confirmed" notice carries the Done
  button and says a late press still counts; when a reminder the owner was alerted about is
  confirmed late, he is told once, with who pressed and when.
- **A voice note, video or photo in an "always" group** gets "I read written messages only";
  stickers, service messages and mention-mode groups stay quiet.
- **"Today" is the moment the question arrived**, not the moment it was answered, so a question
  asked just before midnight keeps its day.
- **Two texts** brought into the bot's voice (the hourly limit, and a command kept for the
  owner). Also: the README's length for the webhook secret, a group's title in the "reminder
  not sent" alert, and a log line when a later round of a reminder turn fails.
Later (correct, waiting): a question in flight when a deploy lands is lost (needs a schema
change; until then, no push while the family is asking); whether `/revoke <id>` survives a tap
in the join alert (owner to try); speaking once in a group that was added but not joined, and
answering a wrong code, both deliberate silences today and the owner's call with the security
gate; the join text's "reply to this message before I am an administrator" (unverified on real
Telegram); a reworded repeat of a reminder creating a second one (the receipt now makes it
visible; matching by schedule would block two medicines at one hour); a batch of small texts;
a command menu for the owner alone; keys on every answer; one queue for all chats; undo for a
mistaken Done (touches D20).
Rejected: asking people to write in the chat that a dose was given (the given-log D19 turned
down), a rewrite that said a late press records nothing (false), a "private bot" text that
invented a cause, an interim "still checking" message, treating edited messages or "thanks" in
an "always" group as faults (by design, D32), dropping "(1/3)" from the repeats.
Not yet done by anyone: reminders have never run against the real Telegram. Before they are
trusted the owner runs, in his private chat: a reminder in three minutes with confirmation and
`/reminders` after it (until each model in the chain has been seen saving one); delivery on
time and another person pressing Done; one left unconfirmed through the repeats and the alert,
then pressed late; a daily one, asked again in other words, then cancelled.
Cost if wrong: a receipt or a second send that misfires adds a line or a repeated message; none
of the six can remove an answer or a reminder.
Review record: built by a developer agent from the ranked list; ciso, PASS-WITH-NITS three times
(the six fixes; then the selective resend and the first receipt filter, which the reviewer
defeated with 20 of 23 look-alikes; then the wider filter, which removed all the forged lines
it tried and kept all the ordinary ones). Open nits: the arrival time has no age limit; the
late-confirmation alert gives an hour without a date; the "written messages only" reply is not
rate-limited; a turn whose text was wholly filtered but did save a reminder is kept in history
as "could not phrase an answer".

## D38 — The bot registers its own command menu (OWNER asked, 2026-12-19)
The owner typed "/" and saw no list: the webhook had been set through a browser address, which
skips the setup script's menu step, and the session cannot do it for him because the bot's
token is a secret it cannot read. The bot now registers the list itself, on the first message
from a joined chat after a deploy that changes the list, and again when the owner changes.
Everyone sees the three everyday commands. Administrators of any group also see `/always`,
`/mention` and `/join`, which only the owner can use (a scope for "the owner in a group" would
need the group's id). The owner's private chat also lists `/docs` and `/chats`; `/revoke` and
`/allow` need a number after them and are left out. A stranger's message triggers nothing. If
the call fails it is logged and not repeated until the list or the owner changes.
This is D37's "command menu for the owner" from the later list, taken now.
Cost if wrong: a menu that shows a command its reader cannot use, which answers "only the
person who set up the assistant can send this".
Review record: ciso, PASS-WITH-NITS twice: a stranger cannot trigger a call, the calls run once
per list and owner, the menus hold only command names. Taken from the review: the README warns
that the browser address for the webhook holds the token and the secret (the owner had opened
it in an ordinary window that morning and was told). Open: the previous owner's chat keeps its
list after ownership moves; a failed call is not retried until the list or the owner changes.

## D39 — Google's free limits for this project, as its dashboard shows them (2026-12-19)
From the owner's screenshot of AI Studio's rate-limit page for the project (free tier):
Gemini 3.5 Flash-Lite allows 15 requests a minute, 250,000 input tokens a minute and 500
requests a day; used that day: 6 requests, 2 of them refused with 503. A question sends about
7,000 tokens (the document), so the binding limits are 15 a minute and 500 a day. The bot's own
daily ceiling on questions is below that, so Google alone can carry a full day when Cloudflare
is out; a reminder request can take up to four calls, which is the case to watch. The row for
3.1 Flash-Lite was not on the screenshot. Google's public pages give no numbers for these
models; they say the daily count resets at midnight Pacific time and is counted per project.

## D40 — Google stays as the fallback, with its free-tier terms in view (OWNER, 2026-12-20)
D28 was ruled on two points only (age, and the EEA/UK/Switzerland rule). Research on 19.12 read
Google's Gemini API terms for the free tier (in force since 23.3.2026) and found more that
bears on this use: "Do not submit sensitive, confidential, or personal information to the
Unpaid Services"; content is used to improve Google's products and human reviewers may read
it; the service may not be used to provide medical advice. Cloudflare states that it does not
train on Workers AI content and keeps none for standard inference. These were put to the
owner with the two options (keep Google as the fallback, or remove the key and let the bot go
quiet when Cloudflare is out). He ruled: keep it as the fallback. So the documents reach Google
only when Cloudflare refuses, as the chain already orders it.
Also learned the same day:
- Cloudflare's allowance was back by 05:45 UTC on 20.12 (the moment it returned was not
  measured). An open issue on Cloudflare's own documentation repository reports the same "4006"
  refusals lasting past 00:00 UTC, with one measured recovery about 24 hours after the last
  use; Cloudflare has not answered it. This fits D27's rolling-day reading and is not confirmed.
- WhatsApp, read on Meta's pages on 19.12: no official way into an existing family group (the
  Groups API is for verified official business accounts, groups the business creates, eight
  people, no buttons); one-to-one is possible with 1,000 free replies a month per number since
  1.10.2026, and a reminder to someone who has not written in 24 hours needs a paid template;
  unofficial clients are against WhatsApp's terms. A consumer "Agents" feature exists in some
  countries; whether in Israel, and whether it can send a reminder, is not known. Telegram and
  the page remain the two ways in.
- Several families without a login per family: researched and parked. The finding is that the
  Telegram group can be the family (the group's id as the tenant, membership as the sign-in to
  the page through Telegram's own identity), one object per family, and that the daily model
  allowance, shared by all families, is what binds (two to five families). The step that
  changes the legal picture is the second family, not the thirtieth. Nothing is built; the
  owner's hobby, not a business. The report is under `docs/research/` (D41).

## D41 — Handover state, research kept in the repository, and test dates that had expired (OWNER asked, 2026-12-23)
The owner is moving his work to another Claude account and asked whether anything is needed.
- The research of 19.12 (several families without a login per family, with its five sets of
  notes, and the WhatsApp rules) lived only in the session's machine. It is now under
  `docs/research/`. The gate's search found one sentence about the family's own circumstances;
  it was reworded before anything reached `main`, and the rest holds no personal detail. Each
  report opens by saying it is background and that this log rules where they differ.
- "Open for the owner" was rewritten to the present state, and a section on what does and does
  not move with a Claude account was added below it.
- Found while running the checks for this: two reminder tests had been failing since the
  evening of 19.12 (so D40's record was committed, to the working branch only, on a failing tree).
  Their fixtures used 19.12.2026, and once that day was in the past the runtime moved an alarm
  set for it to "now". The fixture dates are now 19 to 21.12.2037 (the same weekdays), with a
  comment saying why. No product code changed: the bot already moves an overdue alarm to
  "now", and the failure came from tests faking the date while the runtime's alarm uses the
  real clock. No push to `main` was made in that time.
- The sender's first name in the test fixtures was the owner's own (§3 wants invented names);
  it is replaced. It remains in the history of earlier commits.
Cost if wrong: none to the bot; the research files add about 240 KB of text to the repository.
Review record: reviewer-critic, BLOCK, then PASS-WITH-NITS after the fixes: the block was the
sentence above; also fixed on its findings were a dead pointer in the README, AGENTS.md's list
of standing rulings (D28, D40), an overpromise in the section on moving, the date the tests
began to fail, and a line at the top of each report. Two wording nits taken after the verdict
and shown to the same reviewer.

## Not done
- One bot for several families (today: one deployment per family; the single "family" object
  would become one object per family, with per-family codes).
- Private access only while the person is a member of the family group.
- An escalation chat for unconfirmed medicine reminders.
- Scanned PDFs (a picture of a page has no text to read; D25).
- Measuring when the free allowance actually returns after it is used up (D27; partly, D40).
- Answering a repeated question from a short-lived store (parked by the owner, D36).
- Keeping a question that is in flight when a deploy lands (D37, first of its "later" list).
- Several families, each a Telegram group, with Telegram identity for the page (parked, D40).

## Open for the owner
State on 2026-12-23. The two codes, the Telegram bot and the Google key are all in place and the
bot is live on the page and in the family's Telegram group (D33).
1. **Try a reminder on the real Telegram before trusting one for medicine (D37).** In the
   owner's private chat: ask for a reminder in three minutes with confirmation, check
   `/reminders`, wait for the message and press Done. Then one left unconfirmed, and a daily one
   asked twice in other words and cancelled. Reminders have only ever run against the faked
   Telegram of the tests.
2. **Next fix worth building: a question in flight when a deploy lands is lost** (D37's "later"
   list). Until then, no push while the family is asking.
3. **Small open notes from the reviews** (D35, D37, D38): the arrival time has no age limit; the
   late-confirmation alert has an hour and no date; the "written messages only" reply is not
   rate-limited; the previous owner's chat keeps its command list; a failed menu call is not
   retried.
4. **The family code in the invite link is the weakest point** (ruled in D31; the research: D40): whoever saw the link
   is in for good, and one phone cannot be cut off alone. Left as it is by the owner's ruling.
5. **The bot token and webhook secret were opened in an ordinary browser window** (D38); the
   owner was told and chose to leave it. Replacing the token is described in the README.
6. **Parked ideas**, each with its notes: several families as Telegram groups, and WhatsApp
   (D40; `docs/research/`); answering repeated questions from a short-lived store (D36).

## Moving to another Claude account (2026-12-23)
Everything a new session needs is in this repository: the code, this log, AGENTS.md with the
personas and skills, and the research under `docs/research/`. A new session starts from
AGENTS.md. What lives outside the repository and does not move by itself:
- **The owner's own accounts** (GitHub, Cloudflare, Telegram, Google AI Studio) are not tied to
  any Claude account. The bot keeps running, and Cloudflare keeps deploying `main`.
- **What the old session's environment had and a new one must be given again**: access to
  this GitHub repository, without which nothing can be done; and, only if wanted, a
  Cloudflare API credential (used to read the bot's logs and the live settings, never to
  deploy) and Google's model API for model tests. Without those two a new session can still
  read, change, test and push the code. A new machine needs `npm ci` once, and Playwright for
  the page checks. A new session's working branch may have another name: any branch other
  than `main` deploys nothing.
- **Not in the repository**: the family's real documents, the codes, the tokens and the live
  address (§3). The documents live in the bot's own storage at Cloudflare.
- **The conversation itself does not move.** What was decided in it is in this log.
