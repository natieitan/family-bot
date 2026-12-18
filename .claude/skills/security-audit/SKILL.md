---
name: security-audit
description: >-
  FULL security audit of family-bot ("can a stranger get in, can it be made
  to lie or to cost money"), after access, route, model-boundary, header or
  workflow changes, or on request: a five-domain ciso fan-out, the limits on
  touching the live bot, a clean baseline. Load WITH ciso; a single-diff
  review needs only the persona.
---

# Security audit: the whole product, repeatably

AGENTS.md wins on every conflict (§3 privacy, §5 gates report and never edit,
§8 escalation). Start from the last record: docs/decisions.md, "Review
record", lists what each earlier review fixed, and the entries on access,
ceilings and privacy say what is accepted on purpose (access that does not
expire, eight-character codes, the model being talked into a general
answer). An accepted risk is reported as "accepted, see the entry", never as
a new finding, unless the facts changed. Re-audit a clean area only when its
code changed since that record's commit (`git log <sha>.. -- <paths>`).

## Shape: five ciso passes in parallel, then one critique

One ciso agent per domain, dispatched together, each told which domains the
others own. Then ONE reviewer-critic over the consolidated table: it refutes,
recalibrates severity, and lists what each FIX could break, because the
owner's question is always "how do I fix it without breaking something else".

Every brief says: no repository edits, scratch files in the session
scratchpad, AGENTS.md §3 repeated in full, invented documents only, and
"return findings ranked, each with file:line, who the attacker must be,
whether you reproduced it, a minimal fix, what the fix could break; then a
checked-and-clean list". The attacker column is what keeps a finding that
needs push access from being reported as one any stranger can use.

| # | Domain | Must cover | How to test without touching the live bot |
|---|---|---|---|
| 1 | Access and sessions | both codes and what each grants; the attempt limit and its key; the cookie; a session dying with its code; revoke and allow; owner takeover and its alert; every owner route refusing a family session before reading a body; status codes as an oracle | the vitest harness drives the real Worker and object |
| 2 | Telegram | the webhook secret; replayed and forged updates; callbacks; groups (a visible start code, a strange group, migration); files; what the owner is told | forged updates through the same harness |
| 3 | The page | every place text reaches the document; the content security policy in public/_headers against what the page loads; links built from text; what is kept on the device and when it is cleared; the invite code in the address; everything else served from public/ | browser-checks harness with hostile strings in every faked reply |
| 4 | The model boundary and limits | a document or a question that carries instructions; the reminder tool's validation; the question posing as the server's date line; Markdown cleaning; bursts and overlapping questions against the hourly and daily ceilings and the call caps; draining the free allowance; what reaches logs and alerts | scripted model replies in the harness; a hostile document as invented text |
| 5 | Delivery and secrets | workflow triggers, permissions, pinned actions; who can push to `main` (that is a deploy); a full-history secret scan; wrangler.jsonc; development dependencies and install scripts; anything that could incur cost | read the files; scan a mirror clone in the scratchpad and delete it afterwards |

## The live bot

There is NO standing authorisation to probe the live address. Everything
above is tested locally. Anything sent to the live bot, even one GET, is a
new owner decision (AGENTS.md §8) that names the requests, their number and
their spacing: a wrong code there counts against a real limit and alerts the
owner, a question spends the family's daily allowance, and a message to the
bot lands in a real chat. Never a real code, never a real document. A model
is never attacked through the live service; use scripted replies.

## Traps

- **A proxy's status line.** Behind an HTTPS proxy, a tool's header dump can
  start with the proxy's own "200 Connection Established". Read the LAST
  header block before reporting that something is publicly served.
- **The static server is not the product.** It applies no headers and has no
  Worker. A header or cache finding is confirmed with wrangler's local
  server, not with `python3 -m http.server`.
- **Tests carry fake codes and tokens.** They look like secrets to a scanner.
  Confirm against vitest.config.ts before reporting one, and report a REAL
  one at once, at the head of the report.
- **Push access is prompt-injectable.** Every agent session that can push can
  deploy, and agents read untrusted text (a document, a changelog, a web
  page). Rate every push-access finding against that.
- **Dashboard-only controls.** Secrets, the build command, preview builds,
  the public address, branch protection, the Telegram bot's group settings:
  none is in the repository. List them under "Unverified, owner to check".
  Never call them clean from the code.
- **An instruction to a model is not a control.** "The instructions forbid
  it" is not "it cannot happen". Say which of the two each defence is.

## Output

- One consolidated report to the session: verdict, findings table (ID ·
  severity · attacker · where · fix · break-risk), accepted risks,
  checked-and-clean, unverified owner checks, and the critique's outcome.
  It contains no document text and no real identifier.
- The owner's summary is in Hebrew (voice-and-copy: no identifiers inside
  Hebrew sentences) and ends in an escalation block for anything only he can
  do.
- Fixes ship as SEPARATE small changes in the critic's order, each with its
  own ciso review (AGENTS.md §6). Never one "hardening" change: one
  regression would revert all of them.
- Record the audit in docs/decisions.md, "Review record": the date, the
  commit, what was fixed, what was accepted.
