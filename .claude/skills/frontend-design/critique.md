# Design critique: the method (ours, not vendored)

Load this for any design REVIEW of the page, and whenever the owner says it
"looks generic" or "looks generated". It is a report method: a review reports
and never edits (AGENTS.md §5). SKILL.md beside it is for BUILDING; this file
is how the result is JUDGED.

Provenance: condensed and rewritten from the critique and craft-floor
references of pbakaus/impeccable (Apache-2.0). The method only; none of its
tooling.

## Run it as two isolated passes

Two sub-agents in parallel; neither sees the other's output until both hand
back, because measurements anchor judgment.

- **A, design review** (ux-designer persona): looks at the rendered page and
  the CSS, and judges.
- **B, measurement** (any persona that can run Playwright): measures on the
  rendered page, never from CSS arithmetic. Contrast is sampled against the
  pixels actually behind the text, in light and in dark. Also: font sizes,
  tap targets, focus visibility, reduced motion, overflow at 320px.

Both passes use the page served locally with a faked API (browser-checks
skill), never the live address: phone 390×844 first, then 320 wide, then
desktop; a fresh browser context per state; invented names and texts;
screenshots to the session scratchpad, never into the repository.

Every screen here is in OPERATE mode: a person came to get one answer and
leave. Good means the task done fast, with familiar patterns, and the
product's character in precise details. Review each STATE, not only each
screen: signed out, a refused link, the first empty conversation, waiting
for an answer, an answer, a failed answer, no connection, the owner's
documents (none, processing, ready, failed), the people list.

## What pass A evaluates, in this order

1. **Specificity first.** Cover the title: what on screen belongs only to a
   family's own assistant in Hebrew? Name what is this product's and what any
   chat page could ship unchanged. Answer in one line.
2. **Nielsen's ten heuristics, 0–4 each.** `n/a` where one cannot apply, and
   renormalise: the maximum is 4 × the number scored. WRITE THE SUM OUT and
   check the arithmetic. Most real interfaces land between 20 and 32 of 40.
3. **Cognitive load.** Any point with more than four visible options;
   competing overlays; a control whose result is not obvious before the tap.
4. **The journey.** The peak (the answer arriving, readable at a glance), the
   valleys (the first visit, a minute of waiting, a dead end), and how the
   visit ends.
5. **Personas.** A first-timer; a person who depends on accessibility
   features; and the project persona: a carer who was sent a link an hour
   ago, one hand free, standing at a school gate, who needs one fact now.

## The report

In this order: method line (two passes, or why not) · scores table with the
arithmetic · specificity verdict · two or three strengths, specific · three
to five priority issues · persona red flags · minor notes · three provocative
questions. Each priority issue: what, why it matters to the person, the fix
(selector and `file:line`), severity:

- **P0** blocks the task, breaks a product rule (AGENTS.md §1) or an
  accessibility minimum
- **P1** hurts most people, or makes the product read as anyone's
- **P2** noticeable friction or inconsistency
- **P3** polish

Close with two to four questions to the owner, each tied to a finding with
concrete options; never "who is your audience". Record the answers as dated
rulings in docs/decisions.md, quoting his words, with your recommendation
kept apart from them.

## Showing options to the owner

When a finding becomes a choice (a face, a shape, a colour), the owner picks
from a rendered specimen: "before" and "after" on the real page, the after
as CSS injected for the screenshot only, never a redrawn mock. One variable
per comparison. Re-measure every "after" on its own pixels. Read the
decision log first, so nothing already rejected is offered again.

## What reads as templated

Category defaults, not bans: an owner ruling earns any of them back.
Reaching for one when nothing asked for it means nobody decided.

- Same-size cards of icon + heading + text as the page structure; a card in
  a card.
- An eyebrow label above a heading; numbering on things that are not a
  sequence.
- Gradient text; a gradient as the default emphasis; coloured glow shadows.
- Decorative dot grids, glass and blur used as decoration.
- Emoji standing in for icons.
- One pill style doing three jobs.
- A chat page dressed as a famous chat product: an avatar on every bubble, a
  typing animation that says nothing about how long is left.
- Browser surfaces left default: text selection, caret, scrollbars, focus
  rings.
- Light or dark picked by habit instead of by where and when the page is
  used. This one is used in a dark bedroom and in sunlight; both must work.

## Checks the upstream method lacks: Hebrew and right-to-left

- Direction-bearing icons (arrows, chevrons, "back", "send") mirror; numerals
  and marks never do.
- Mixed Hebrew, Latin and number lines (a time, a dose, a phone number, a
  file name) read in the right order on screen, not only in the source.
- Hebrew at small sizes: its x-height runs small, so a functional label under
  about 12px is a finding even when a Latin one would pass.
- Measure: 55–75 characters per line for Hebrew body text; an answer bubble
  on a wide screen must not run longer.
- The text box and its send button sit where a right-to-left thumb expects.

## Never a finding to fix

- What the bot answers and refuses is the product's rule (AGENTS.md §1), not
  a design choice.
- Plain text only: no rich formatting inside answers, however much better a
  list would look.
- No reminders on the page, and nothing else docs/decisions.md rejected: say
  so when a finding touches one, and stop there.
