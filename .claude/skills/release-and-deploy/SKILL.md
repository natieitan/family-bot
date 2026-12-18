---
name: release-and-deploy
description: >-
  How family-bot is released and operated: Cloudflare deploying main, the
  wrangler dry run, wrangler.jsonc traps, secrets, the engine chains, schema
  changes in the Durable Object, the Telegram webhook, stopping and rolling
  back, the GitHub workflow. Load for any of those.
---

# Release and deploy

AGENTS.md wins on every conflict. README.md ("Deploy", "Operating it") is the
owner's guide and the home of the setup steps; this skill is what a session
must know before touching delivery. Do not restate README.md here.

## The one release path

    working branch → checks → gate PASS → push to main → Cloudflare builds and deploys

- A push to `main` IS the release (AGENTS.md §6). There is no staging and
  preview builds are off, so nothing unreviewed is ever served.
- Never `wrangler deploy` or `npm run deploy` from a session: it would put
  the working tree live, apart from git, with whatever account the machine
  holds.
- GitHub Actions only runs the tests, and reports after the fact: unless the
  owner has set a build command in the Cloudflare project, a push to `main`
  goes live whether or not the tests pass. So the local gate is the real one.
- A session does not poll the build or sign in to the live bot. Report
  "pushed"; the owner sees the Deployments tab.

## Before pushing a change to src/ or wrangler.jsonc

    npx wrangler deploy --dry-run --outdir <scratch dir>

It bundles the Worker and validates the config as Cloudflare would, without
an account. `npm test` does not: the tests describe the Worker in
vitest.config.ts and never read wrangler.jsonc.

## wrangler.jsonc: what not to tidy

- `keep_vars`: values added in the dashboard survive a deploy. Removing it
  wipes them on the next push.
- `migrations`: a tag that has been deployed is never edited or removed. A
  new Durable Object class or a rename is a NEW tag appended to the list.
- `assets.run_worker_first` lists the routes the Worker answers; a new route
  outside those prefixes is served as a missing static file instead.
- Everything under public/ is uploaded and served to anyone. No notes, test
  files or drafts there.
- The cron line is the safety net for a missed alarm. It is not the
  scheduler; do not move work onto it.
- `vars` are public configuration. Nothing secret goes in this file.
- `compatibility_date` is raised deliberately, with the tests and the dry
  run, and the same date in vitest.config.ts.

## Secrets

Set by the owner in the Cloudflare project, never from a session, never in a
file, never echoed. Names and what each is for: README.md. Locally,
`.dev.vars` (git-ignored) from `.dev.vars.example`. A new secret means: the
example file, README.md, the test value in vitest.config.ts, and behaviour
that is safe when it is missing (the bot refuses sign-in until its codes
exist; an optional channel stays off).

Changing a code signs out every browser that used the old one. Say so when
proposing it.

## The engine chains

The answering chain and the document-reading chain are variables in
wrangler.jsonc, tried in order; a leading `~` marks a last resort whose
answers carry the "please double-check" note.

- A model is added, moved or removed on a MEASURED run: the owner's test
  questions on the live service, the count right and wrong, the date, written
  into docs/decisions.md. Free-tier model names come and go; an unknown one
  is logged and skipped, which hides a typo. Check the name against the
  provider's current list.
- A provider that is not already allowed to read documents goes through the
  legal gate and the owner first (AGENTS.md §3), however good its answers.
- Count the allowance: the log holds the measured cost per question.

## Schema changes

The schema is created in src/store.ts with "create if not exists", which
skips a table that already exists. On the live database a new column or
index therefore needs an explicit, idempotent alter step there, tested from
a database in the OLD shape, not only a fresh one. Never drop or rename a
column that holds documents, reminders or access in the same change that
stops using it. There is no backup of the Durable Object from a session: a
destructive schema step is an owner decision (AGENTS.md §8).

## Deploys and work in flight

A deploy restarts the object. A question taken from the queue at that moment
is lost without a reply, and a due reminder waits for the next alarm or the
minute tick. Avoid pushing to `main` around a reminder the family depends
on when the owner has said when those are, and say in the report when a push
lands.

## Telegram

The webhook is registered once with scripts/telegram-setup.mjs, run by the
owner with the token in the environment. A session never holds the token. A
change to the webhook path or the secret's handling needs the registration
run again: say so in the report.

## Stopping and rolling back

Both are the owner's, in the dashboard: README.md, "Stop everything now". To
undo a bad release from a session, revert the commit on the working branch
and take the revert through the same gate to `main`. Fix forward; a dashboard
rollback does not roll back the database.

## The GitHub workflow

.github/workflows/ci.yml runs the two check commands on pull requests and on
`main`. Keep: `permissions: contents: read`, actions pinned to a full commit
with the version in a comment, `persist-credentials: false`, no secrets. Any
change to it is ciso's to review. Adding a deploy job, a token or a
scheduled job is an owner decision: the deploy was moved to Cloudflare so
that no broad token lives in GitHub.

## Free tiers

Nothing here may need a payment method (AGENTS.md §10). Before using a
platform feature, check on the web, with the date, that it is on the free
plan and what its limit is. A paid feature is refused and reported.
