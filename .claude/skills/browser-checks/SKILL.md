---
name: browser-checks
description: >-
  Checking the page in a real browser: public/ served by python3 -m
  http.server, the API answered by a fake, driven with Playwright. Load for
  any change under public/, or any behaviour that needs the rendered page, a
  gesture, storage or a viewport. Not part of npm test.
paths:
  - "public/**"
---

# Browser checks: the page as a person meets it

AGENTS.md wins on every conflict. `npm test` drives the Worker, not the page:
nothing in it loads public/app.js. So a change under public/ owes a run in a
real browser before its gate, and the run is said in the report (what was
driven, what was seen).

This repository has no committed browser tests yet. The pattern is a script
per change, kept in the session scratchpad. `harness.mjs` beside this file is
a working start: it serves public/, fakes `/api/*`, and runs two scenarios
(signed out; signed in with one question). Copy it out, add the scenario your
change needs, run it from the repository root, read the exit code.

    cp .claude/skills/browser-checks/harness.mjs <scratchpad>/check.mjs
    node <scratchpad>/check.mjs ; echo "exit=$?"

Playwright is the machine's own copy, not a dependency here; the harness says
where it looks. Do not add it to package.json to make a check run: a new
dependency is its own decision.

## Which change owes which scenario

| The change touches | Drive at least |
|---|---|
| sign-in, the invite link, the code field | signed out; a refused code (401); used-up tries (429); setup missing (503); the code arriving in the address and leaving it |
| asking and answers | one question; several at once up to the page's limit (`MAX_WAITING` in app.js), each answer under its own question; one more refused; a failed answer and its "ask again" |
| the kept conversation | a refresh keeps it; sign-out and a refused session clear it, in a second tab too; a question waiting at reload shows as unanswered |
| connection handling | every request aborted: the retry screen, no stuck button, nothing erased |
| the owner's screen | a family session never sees it (403); add, edit, switch off and delete a document; disconnect someone |
| layout or CSS | 320px and 390px wide, then desktop; light and dark; no sideways scroll; focus visible |

## Rules that keep a check honest

- The fake answers the same shapes the Worker does. Read the route in
  src/index.ts before writing a fake reply, and re-read it when a check fails:
  a fake that drifted proves nothing.
- A fresh browser context per scenario. The page keeps its conversation in the
  browser's storage, so a later scenario in the same context inherits it.
- Wait for the condition (a locator, a request seen), never a fixed sleep.
- Assert what the page SENT as well as what it shows: the fake records every
  request.
- A row that guards an absence needs the thing present first. "Nothing left
  after sign-out" passes on an empty conversation; fill it, assert it is
  there, then sign out.
- After a green run, break the code on purpose and watch the row fail. A check
  that cannot fail is not evidence.
- Collect page errors and fail on any.
- Invented names and texts only. Never the live address, a real code or a
  real document.
- Screenshots and scripts stay in the scratchpad, never in the repository.

## What the static server cannot show

`python3 -m http.server` does not apply public/_headers, so the content
security policy, the cache rule and the not-found page are not exercised, and
there is no Worker behind it. For those, `npm run dev` (wrangler's local
server, with `.dev.vars` copied from the example) serves the page with its
headers and the real routes; point the same Playwright script at it with the
fake switched off, and sign in with the example codes. The local server binds
the real model service: do not ask it questions unless the owner wants the
allowance spent.

A check worth keeping for every change is a candidate for a committed test;
adding Playwright to the repository and to CI is a decision for the owner.
