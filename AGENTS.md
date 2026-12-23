# AGENTS.md — family-bot

The single instruction source for every session on this repository; CLAUDE.md
points here. Change it in the same change that alters a rule. Section numbers
are permanent ids, never reused. The method was first worked out in the
owner's other project (shlangi) and is restated here in full.

## 1. Product

A private Hebrew assistant for one family. The owner adds documents; the family
asks questions and gets answers from those documents and from the clock, and
from nothing else (D15). Two ways in, one brain: a browser page, and optionally
Telegram (questions, the family group, reminders). README.md describes how it
works and how it is deployed; docs/decisions.md says why.

Product rules (never violate):
- Answers come from the documents and the facts the server attaches (weekday,
  date, time). No general knowledge, no alternatives the documents do not
  hold, no closing notes (D15, D17).
- The bot does not know what already happened: for "was the medicine given",
  it says what the documents prescribe and to check with whoever was there,
  never a bare yes (D20). A wrong confident answer about a dose or a pickup is
  the worst failure this product has; weigh every change against it.
- Everything shown or sent is plain text. Nothing from a document or a model
  is ever interpreted as markup (D7).
- Hebrew and right-to-left, for a family, including carers who set nothing up.
- Free tiers only (§10): when a quota runs out the bot goes quiet, never bills.

## 2. Repo map

    src/index.ts      Worker entry: /api/* for the page, /telegram/webhook, the minute tick
    src/bot.ts        the Durable Object: access, limits (LIMITS), queue, reminders, bot texts (TEXT)
    src/assistant.ts  the instructions to the model (buildSystem) and the answer loop
    src/engine.ts · ingest.ts · store.ts (schema) · telegram.ts · time.ts · util.ts
    public/           the page, no build step: index.html, app.js, app.css, _headers
    test/             vitest in the Workers runtime; Telegram and the models are faked
    scripts/          helpers run by hand · docs/decisions.md the decision log (§7)
    docs/research/    dated research reports and their notes; background, never rules
    wrangler.jsonc    Cloudflare config: bindings, the engine chains, the timezone
    .github/workflows/ci.yml   tests only; Cloudflare itself deploys `main`
    .claude/agents/   the personas (§5) · .claude/skills/ the skills (§12)

## 3. Privacy and secrets

The documents describe a real family, children included. Treat every document,
question and answer as private, and the repository as if it could leak.

- Documents, questions and answers never go into a commit, a test, a log line,
  a decision entry or a request to any outside service, except the model
  providers the owner has allowed (D21). Tests and examples
  use invented text with invented names. The owner's real document may be
  used for a model test from the session's scratch area only, never from a
  commit, a test or a fixture.
- No person's details (a name, a child's details, a phone number, a handle)
  in any file, and never in a request to a third party (a header, a URL, a
  body, a prompt to an outside tool) unless the owner asked for that request.
  Excepted: this project's own GitHub, Cloudflare and Telegram.
- Logs carry ids, counts and provider error text only (D8).
- Which outside service may read documents is the owner's ruling. Free model
  tiers may, Google's included (D21). Any new provider still goes through
  the legal gate first, which checks its terms; one that is not a free model
  tier, or a tool that would keep or publish documents, then also needs the
  owner. Never straight into a chain.
- Secrets live in the Cloudflare project; locally in git-ignored `.dev.vars`
  (only `.dev.vars.example` is tracked). Never print, commit or forward a real
  code, token or key; account ids and the live address stay out too.
- A subagent that skips this file gets this section in its brief. A breach
  heads the next report: what, where, when.

## 4. Checks

    npm run typecheck && npm test      # the whole gate; CI runs the same two commands

- Join with `&&`, never `;`, and read the exit code: piped output hides a
  failure. Tests never call a real model, Telegram or the network.
- Logic changes in src/ ship with a test (family-bot-testing skill).
- A change under public/ owes a browser check: the page served by
  `python3 -m http.server` from public/, driven by Playwright with the API
  answered by a fake. Pattern and a runnable harness: browser-checks skill.
  The page's own regression set: `node scripts/page-check.cjs` (run by hand).
  If Playwright is not available, say so in the report: the check is
  skipped, not passed.
- A test against the account's real models spends the family's own daily
  allowance (D26): set a neuron budget first, at most 2,000 a day for all
  tests together, count as you go, and stop at the budget. Never fan out
  several agents on the same account.
- After editing src/ or wrangler.jsonc: `npx wrangler deploy --dry-run
  --outdir <scratch dir>`. Never a real `wrangler deploy` from a session.

## 5. Working modes — blast radius first

Pick by blast radius, not diff size. High: access and sessions, the
instructions to the model, reminders, limits, which service reads documents,
wrangler.jsonc, the workflow. One line there outranks a large CSS diff.

- The session plans, implements, orchestrates and reports. It dispatches the
  developer persona only for a large contained build (three or more files, or
  a real edit, test, read-errors loop) from a self-contained brief.
- A gate is a DISPATCHED persona reviewing work it did not write. It reports
  and never edits. The session never grades its own diff.
- ciso gates anything touching src/, public/, wrangler.jsonc, the workflow,
  scripts/, hooks or settings, and any security question.
- reviewer-critic gates decisions, plans and rules (this file, personas,
  skills, README), and any step that is irreversible or costly.
- legal is mandatory before a new outside service or model provider receives
  documents or questions, or a change to which outside service receives
  them, or to what is kept or logged on the server beyond D8 (§3).
- qa-tester, ux-designer, copywriter, pm and architect advise with fresh
  eyes; they are not the push gate unless the owner says so.
- One reviewer by default. A fix made after a review goes back to the SAME
  reviewer before the push: part of the one review, not a second one.
- "Use the fleet": several personas review the same thing independently,
  then reviewer-critic checks their claims against the code and ranks them
  (fix now, later, rejected with the reason). The owner approves what gets
  built and the round is recorded (D19 is the worked example). Expensive:
  only on his word, or where he said to decide with the fleet in his absence.
- Announce the pick and one line of why; the owner can veto.

## 6. The push rule

`main` is the release: Cloudflare builds and deploys every push to it. Any
other branch deploys nothing (the working branch so far: `claude/initial-build`).

A push to `main` needs all three:
1. the checks in §4 green on exactly what is pushed;
2. one gate's PASS on that exact diff (§5 picks which), ending
   `VERDICT: PASS` or `VERDICT: PASS-WITH-NITS`. Anything changed after the
   verdict goes back to the same reviewer first; a BLOCK stays until that
   persona passes the current diff. Older records saying PASS WITH FIXES
   mean the fixes were made and re-checked before the push; FAIL means BLOCK;
3. the owner's go-ahead for that work: his word in chat for the item, or his
   standing instruction for the session. A standing instruction covers the
   work he named; "decide with the fleet" covers choices inside that work,
   never new scope (§8). Without it the work waits on the working branch
   and is listed in the report.

Also: one push per reviewed unit, never one per step and never to find out
whether tests pass. `git branch --show-current` before every commit; stage
exact paths, never `git add -A`, `git add .` or `git commit -a`; changes you
did not make belong to another session. Add the review record (what was
reviewed, gate, verdict, what was fixed) to docs/decisions.md in the last
commit of the reviewed unit, before the push; the record line is part of
the diff the gate sees. Deploying any other way, rolling back, secrets and
dashboard settings are the owner's (§8; release-and-deploy skill).

## 7. Decisions

docs/decisions.md is the one record. One entry per decision, under the next
free D-number: what was decided, why, and what it costs if wrong. An entry the
owner ruled says so in its heading with the date, `(OWNER, 2026-12-18)`, or
`(OWNER asked, …)` when his request started it; unmarked entries were made
while building and can be vetoed. Measurements carry the date and the numbers.
Rejected options are recorded with the reason. A decision is made once: read
the log before asking. Keep its "Not done" and "Open for the owner" current.

## 8. Escalation (never guess)

Product direction or scope, anything irreversible or costly (deploying outside
§6, deleting, spending, a payment method, a new service), which provider may
read documents, legal doubt, or anything contradicting this file: stop and end
the turn with

    🚧 DECISION NEEDED — <one-line question>
    Options: A) …  B) …
    Recommendation: <option> — <one line why>
    Blocked: <what cannot proceed>

In Hebrew it keeps the four parts with Hebrew labels, options lettered
א / ב / ג on their own lines, and no identifier inside a Hebrew sentence
(voice-and-copy skill). Show the actual text or screen being decided. Carry
on with whatever does not depend on the answer, and record the answer (§7).

When the owner is away and has said to decide with the fleet: run it (§5),
take the critic's ranking, build only what is reversible and inside §10,
record it as an unmarked decision, and leave the rest as 🚧 blocks.

## 9. Keywords that force a mode

`quick` / `just do it`: the session does it inline, no dispatch (the push
gate still applies) · `use the fleet`: the fleet round in §5 · `seccheck`
ciso · `critique` reviewer-critic · `legalcheck` legal · `spec` pm · `design`
architect · `ux` ux-designer · `qa` / `e2e` qa-tester · `copy` copywriter.
A persona can also be named in the request; a skill is forced with
`/<skill-name>`.

## 10. The owner's standing rulings

- Free tiers only, and no payment method on any service, so outside abuse
  cannot cost money (D4). A step that needs one is refused and reported.
- The product rules in §1 (D15, D20), and the access-code length (D5).
- These documents may go to free model tiers, Google's included (D21, D28), Google as
  the fallback only, with its free-tier terms put to him first (D40).
- Deploying outside §6's flow (a dashboard deploy, a rollback, `wrangler
  deploy`), spending, deleting data and anything in a dashboard are his.

The log outranks this list; when they differ, fix the list.

## 11. Session hygiene

- Chat with the owner is in Hebrew; identifiers stay outside the Hebrew
  sentence (voice-and-copy skill). Report results as they are: a failing
  test with its output, a skipped step as skipped.
- Before designing the mechanics of something other products already solve
  (a chat view, a sign-in, an upload), look at how the good ones do it, name
  them, and say what is copied and what is not. A source someone can open,
  never a recollection.

## 12. Skills (.claude/skills/)

| Skill | Load when |
|---|---|
| family-bot-workflow | any task that edits the repository, first |
| family-bot-testing | writing or changing a test |
| browser-checks | any change under public/, or behaviour that needs the rendered page |
| release-and-deploy | deploys, wrangler.jsonc, secrets, the engine chains, the schema, rollbacks, the workflow |
| voice-and-copy | any Hebrew text on the page or in the bot, and any Hebrew an agent writes to the owner |
| frontend-design | new interface or a visual change; a design review uses its critique.md |
| security-audit | a full audit of the whole product (with ciso); one diff needs only the persona |
| dependency-review | the version report, on request (report only) |
| instructions-audit | auditing this file, the personas and the skills |

## 13. One home per fact

Rules live here. Limits and timings live in `LIMITS` (src/bot.ts); bot texts in
`TEXT` there and page texts in public/app.js; the instructions to the model in
`buildSystem`; the engine chains in wrangler.jsonc; reasons in
docs/decisions.md. Personas and skills point to these and never restate a
number. When a fundamental fact changes, grep the whole repository for the old
value, .claude/ and README.md included, and fix every hit in the same change.
