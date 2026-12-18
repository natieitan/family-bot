---
name: instructions-audit
description: >-
  Health check of family-bot's instruction system (AGENTS.md, the personas,
  the skills). Use to audit the agent setup, after a restructure, or when an
  agent ignored a rule: drift from the code and the decision log, staleness,
  duplication, weight, rule-following.
---

# Instructions audit

Output: a report to the session (findings and a fix list). Never edit the
files during the audit: report, then fix in a separate change that goes to
reviewer-critic. Usually run BY reviewer-critic.

## Drift checks (mechanical: run them, do not eyeball)

- **Facts restated instead of pointed to.** Grep .claude/ and AGENTS.md for
  numbers (limits, timings, counts, sizes), model or provider names, version
  identifiers, route paths and Hebrew strings copied from the code. Each fact
  has one home (AGENTS.md §13); a copy in a persona or skill is a finding,
  because it fossilises. No model name or version identifier belongs in any
  instruction file.
- **Against the code.** Every file path, command, constant name and route an
  instruction file mentions must exist: check each with ls or grep.
- **Against the decision log.** Every rule in AGENTS.md §1 and §10 traces to
  an entry in docs/decisions.md, and no entry since the last audit
  contradicts an instruction. An owner ruling made in chat and missing from
  the log is the most serious finding here.
- **Section references.** Every "AGENTS.md §N" in a persona or skill lands on
  a section whose topic matches.
- **The indexes agree.** The skills table (AGENTS.md §12), the folders under
  .claude/skills/, and the skills each persona names; the keyword table
  (§9) and the personas under .claude/agents/.
- **Privacy.** Grep the instruction files for anything that looks like a
  person's name from the family, a phone number, an account id, a live
  address or a code. Any hit is a finding and is reported first.
- **Nothing from elsewhere.** No path, product fact or rule from another
  project. The method's origin is credited in one line of AGENTS.md and
  nowhere else.

## Efficiency checks

- Weight: AGENTS.md is loaded into every session, so every paragraph in it
  pays rent on every task. Aim for about 200 lines; a persona about 60; a
  skill body short enough to survive a long session (the start of a skill is
  what stays loaded, so what must survive comes first). When a skill
  outgrows that, move what only some tasks need into a sibling file in its
  folder and leave a one-line trigger.
- Persona descriptions are routers: a trigger on a bare word that also
  appears in file names sends routine work to an expensive persona. Trigger
  on a request, never on a word.
- Additions since the last audit: for each new paragraph ask whether it
  belongs in AGENTS.md, a skill, README.md or the decision log.
- Duplication: any rule stated in two places where one is not a pointer.

## Behaviour checks (sample, do not boil the ocean)

- The last three pushes to `main`: is each in the "Review record" with its
  gate and verdict? Did a fix after the review go back to the same reviewer?
  Did logic changes ship with tests, and page changes with a browser check
  said in the report?
- The last few decisions: marked OWNER only where he ruled, dated, with the
  cost if wrong; rejected options recorded.
- Commits: exact-path staging (no unrelated files swept in), plain one-line
  messages, nothing private in a message.
- If an agent recently ignored a rule: diagnose WHERE the system failed (the
  rule missing, buried, or in a skill whose description did not fire) and
  fix the system, not the incident.
- If the same mistake cost two rounds, a text rule has failed and a
  mechanical guard (a hook, a test, a CI step) is the proposal. Proposing
  one is in scope; adding one is the owner's decision.

## Report format

Findings ranked: 🔴 a rule contradiction, a privacy hit, an unrecorded owner
ruling · 🟡 staleness, duplication, a broken reference · 🟢 efficiency
suggestions. Each with file and line and a one-line fix. End with the line
counts of AGENTS.md, each persona and each skill, against the last audit's.
