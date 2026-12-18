---
name: family-bot-workflow
description: >-
  Load FIRST for any task that edits the repository (code, page, docs, rules,
  one line): the checks, the independent review every push to main owes, how
  to dispatch a reviewer, commits, shared checkout rules, the decision entry,
  the report to the owner. Read-only work does not need it.
---

# How a change ships in family-bot

AGENTS.md wins on every conflict; this is the procedure behind its §4 to §8.

## The loop

1. Read what the change touches, and docs/decisions.md for anything already
   decided or rejected about it.
2. Make the change on the working branch. Logic in src/ gets a test
   (family-bot-testing); the page gets a browser check (browser-checks).
3. `npm run typecheck && npm test`, read from the exit code. After src/ or
   wrangler.jsonc: the wrangler dry run (AGENTS.md §4).
4. Commit by exact path.
5. Dispatch the gate (below). Fix, and continue the same reviewer until its
   verdict covers the current diff.
6. Push: the working branch at any time; `main` only with AGENTS.md §6's
   three conditions.
7. Record: the decision entry if one was made, and the review record.
8. After a push to `main`: Cloudflare builds and deploys it. Say in the
   report that it was pushed and that the build is Cloudflare's; do not poll
   it. The owner sees a failed build in the project's Deployments tab.

## The independent review

No push to `main` without one dispatched reviewer's PASS on the exact diff.
Never the session's own reading, never the developer that wrote it. No size
exemption: a one-line change to the instructions to the model changes what a
carer is told.

- Which reviewer: AGENTS.md §5. A mixed diff: the highest blast radius picks,
  and it is still one.
- The brief: the range (`git diff origin/main...HEAD`, or the uncommitted
  diff), what changed and why, what to attack, which checks already ran and
  their result, and AGENTS.md §3 for a reviewer that may fetch anything. Never
  the verdict you hope for.
- Commit before dispatching, and do not edit while it runs: a review of a
  tree that then moved is a review of something else.
- Reviewers share the checkout. Run one at a time when they run commands;
  ones that only read can run side by side.
- Findings fixed: continue the SAME reviewer, say what changed, ask it to
  re-check that. It has the context, so the pass is short.
- BLOCK: fix and return to that persona. Another persona's PASS does not
  clear it.
- A nit you decline: say why in the report to the owner.

## Commits and the shared checkout

- `git branch --show-current` and `git status` before every commit.
- Stage exact paths. Never `git add -A`, `git add .` or `git commit -a`:
  another session may be working in the same checkout, and its changes are
  not yours to commit or to revert.
- One commit per logical change. The message is one plain sentence saying
  what the product now does or what the person now sees ("Sign-out that did
  not reach the server says so and stays signed in"), then the attribution
  trailer the tool gives. No prefixes, no ticket numbers.
- Never a force push to `main`. Never rewrite pushed history without the
  owner.
- No document text, question, name or code in a commit message.

## The decision entry

When the change decided something (a behaviour, a limit, a model, a rejected
option), add an entry to docs/decisions.md in the same change, in the shape
AGENTS.md §7 gives. Mark it OWNER only when the owner ruled it, with the
date; quote his ruling's substance, not your reading of it, and read an
objection at its exact width: narrowing or widening a ruling is his to do.
Measurements carry the date and the numbers. Update "Not done" and "Open for
the owner" when the change moves something in or out of them, and README.md
when it changes how the bot works or is operated.

## The report to the owner

In Hebrew, short, identifiers outside the Hebrew sentences (voice-and-copy).
It says: what changed for the person using the bot; what was checked and how
(the two commands, the browser scenarios, a real-model run with its count);
the gate and its verdict; what was pushed where; and what is left open, each
open item as a 🚧 block when it needs him (AGENTS.md §8). A failing check is
reported with its output, a skipped step as skipped.

Asked "is it done?" after a push to `main`: answer in three rows. Build:
pushed, Cloudflare builds it (or what the owner reported). Live: what you
could verify, or "not checked" and why; a session does not sign in to the
live bot. Left open: the follow-ups, or none.

## A finished plan

Before building anything larger than a fix, the plan names: what is stored
and what each field is for; the access surface; the limits it needs; every
Hebrew text for every state; what in README.md and the log it makes wrong;
the slices; how to switch it off; the gate it owes; and the open decisions
with options. Record that walk in the plan as a table, one row per item. A
checklist that can be skipped in silence is not a checklist.
