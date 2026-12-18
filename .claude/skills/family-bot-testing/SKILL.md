---
name: family-bot-testing
description: >-
  Testing conventions for family-bot: vitest in the Workers runtime, the real
  Worker and Durable Object with Telegram and the models faked, where tests
  live, what must be tested, how to test time, alarms and limits. Load when
  writing or changing any test.
---

# Testing conventions

AGENTS.md wins on every conflict.

## Runner

- vitest with the Cloudflare plugin: tests run inside the Workers runtime
  against the real Worker and the real Durable Object with SQLite.
  `npm test` runs all of them; `npx vitest run test/time.test.ts` runs one
  file. `npm run typecheck` is the other half of the gate and covers test/.
- vitest.config.ts describes the Worker for tests on purpose, instead of
  reading wrangler.jsonc: that file binds the real model service, which a
  test must never call. A new binding or variable the code reads is added in
  both places, with a test value there.
- No other runner, no new test dependency without a decision.

## Where tests live

- test/bot.test.ts: end to end through the Worker's own entry (`SELF.fetch`
  for the page's API and the Telegram webhook), grouped by what the person
  does. Most new behaviour is tested here.
- test/engine.test.ts, telegram.test.ts, time.test.ts: pure modules, tested
  directly.
- The page (public/) is not covered by `npm test`: the browser-checks skill.

## What must be tested

- Any logic change in src/ ships with a test in the same change.
- Drive a handler, do not read its source: send the request a browser or
  Telegram would send and assert the reply, what was stored, and what the
  fakes recorded.
- Every rule in AGENTS.md §1 that code enforces has a test that fails when
  the rule is broken: plain text out, the question that cannot pose as the
  date line, the reminder that is not created twice, the limits.
- Access: a new route gets three rows at least: no session, a family
  session, the owner. A family session reaching an owner route is the bug
  to rule out first.
- A limit is tested at the limit and one past it, reading the number from
  `LIMITS`, never a copied literal.
- A bug fix starts with the test that shows the bug.

## The fakes

- The outbound network is replaced by a recording fake: Telegram calls and
  model calls are captured, and scripted replies decide what the model
  "says". A test asserts on what was SENT to the model (the instructions,
  the date line, the documents) as well as on the reply.
- A scripted model reply tests the bot's handling, never the model. Whether
  a real model follows the instructions is shown by a real run, by hand, on
  invented or owner-provided material, with the date and count recorded in
  docs/decisions.md. Never claim model behaviour from a unit test.
- Make the fake refuse (a status, an empty answer, a delay) to test the
  chain: next engine, the last resort's note, everything down.

## Time, alarms and state

- No real clock dependence: use vitest's fake timers or pass the instant;
  check both sides of midnight and the configured timezone.
- Alarms do not fire by themselves in a test: run the object's alarm
  explicitly, then assert what was sent.
- State does not leak between tests: reset storage before each, and give
  each test its own chat ids.
- Overlap is tested with a delayed fake, not with luck: two questions in
  flight, then assert each got its own answer and the history holds both.

## Rules of thumb

- Deterministic and offline. A test that needs the network is wrong.
- Invented documents, names, codes and tokens only. Never a line from a
  real document, never a real code. Fake codes look fake.
- Hebrew replies are asserted by a short, stable fragment, as the existing
  tests do (`TEXT` is not exported). Assert the whole sentence only where
  the wording IS the behaviour, so a copy change does not break logic tests.
- A test of an absence needs the presence first: "the log line carries no
  question" must see the log line.
- After writing a test, break the code on purpose and watch it fail, and
  confirm the break really landed before reading a green run as a miss.
- Never weaken an assertion or raise a timeout to get to green; flag the
  product bug instead.
- A flaky test is a finding, not a retry.

## After writing a test

`npm run typecheck && npm test`, exit code read, before the gate
(family-bot-workflow).
