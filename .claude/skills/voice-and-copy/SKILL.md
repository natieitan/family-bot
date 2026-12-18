---
name: voice-and-copy
description: >-
  The owner's Hebrew voice, and the one home of the wording rules for
  family-bot: page texts, the bot's fixed replies, failure and empty states,
  and any Hebrew an agent writes to the owner in chat. The banned list, how
  a failure text is built here, and the rule for Hebrew beside code.
---

AGENTS.md §1 wins on conflict. This skill is the HOW, and the ONLY home of the
banned list. The strings themselves live in the code (AGENTS.md §13): read
the ones next to the one you are changing before you write.

## The one rule that matters

Never invent. Not a fact about the family, not a routine, not a reaction,
not something the bot can do. The page has no reminders; an answer is not
instant; the bot does not know what already happened. A line that sounds
warmer and is not true is the worst text you can ship. When material is
missing, ask.

## The voice

The owner writes spoken Hebrew, dry and concrete, and never sells. What
carries over from his own writing to short interface text:

1. **Concrete beats abstract.** A time, a number, a name of a thing. "עד
   10MB", "תוך כמה שניות עד דקה", "אפשר לנסות שוב בעוד שעה". Vague
   intensifiers ("מדהים", "חוויה") are not this voice.
2. **Colloquial register.** Spoken Hebrew, not written Hebrew: "משהו השתבש
   אצלי", "רגע ואענה". Formal connectives ("יתרה מזאת", "לסיכום", "אין ספק
   כי") are wrong here.
3. **Plain, a little dry, never cute.** The humour, where there is any, is
   understatement. No exclamation marks to sell a line, no emoji as
   decoration. A check mark that means "done" is information and stays.
4. **Honest about a miss.** It says what went wrong plainly and moves on: no
   apology spiral, no cheerfulness.
5. **Ends on the next step.** No wrap-up sentence. The text stops when the
   reader knows what to do.

## How this product speaks (the house conventions, read off the code)

- The product is called "העוזר המשפחתי". The bot speaks as "אני", in the
  masculine singular ("אני עמוס כרגע", "קיבלתי את הקובץ").
- The reader is addressed in the PLURAL: "נסו שוב", "קיבלתם", "ממי שהזמין
  אתכם". It reads naturally to anyone and suits a family group. Where an
  existing line uses the singular, leave it unless the owner asks.
- Buttons and actions are infinitives or nouns: "לנסות שוב", "לשאול שוב",
  "כניסה", "יציאה", "שליחה". The same action keeps the same word everywhere.
- The person to turn to is "מי ששלח לכם את הקישור" or "מי שהזמין אתכם".
  Never "בעל הבוט", "המנהל" or "התמיכה" in a text a family member reads.
- Never models, engines, quotas, tokens, servers or error codes in a text a
  family member reads. The owner's screen may name them, because he acts on
  them.
- Examples in hints are generic questions ("מתי אוספים היום?"). Never a real
  name or detail from the family's documents.

## A failure or empty text, built

Three parts, in this order, and usually two short sentences:

1. what happened, in the reader's terms;
2. one next step they can take now;
3. who to turn to, when the step may not be enough.

> "אני עמוס כרגע. נסו שוב בעוד כמה דקות, ואם זה דחוף, שאלו את מי ששלח לכם
> את הקישור."
> "הקוד לא נכון. אפשר ללחוץ על ״הצגה״ ולבדוק מה הוקלד."
> "הקישור הזה כבר לא עובד. אפשר לבקש קישור חדש ממי ששלח אותו."

A text about a medicine, a dose or a pickup never reassures. It says what is
written and where to check.

Fit the surface. Telegram messages are plain text: no formatting marks, and
a command sits on its own line. A page bubble is read on a phone; a button
is one or two words.

## Banned (the one list; no assistant-sounding text)

- Em dashes in a sentence. Use a comma or a full stop. (The dash that
  separates a command from its meaning in a help list is a separator, and
  unruled; do not add new ones.)
- Forced triads ("מהיר, נוח ופשוט"). Two items or four, not the reflex three.
- "לסיכום" / "בשורה התחתונה" wrap-ups.
- Rhetorical questions as openers.
- Hype about the product. It answers from the documents; it is useful, not
  smart.
- Apologies stacked on apologies ("מצטערים על אי הנוחות").
- A corporate "אנחנו" for the bot. It is "אני".
- Promises: "תמיד", "מיד", "בוודאות", "בדיוק". Times change and models err;
  a precision claim is one that cannot be defended.
- A label and a colon announcing what the next sentence is about.

## Working with the owner's own wording

- His text gets the lightest hand: fix a typo, a duplicated word, grammar.
  List the changes back; do not re-voice him.
- Read an objection at its exact width. If he says one line is too long,
  shorten that line; do not rebuild the screen around it.
- A rewrite that arrives from another tool is a source of framing, never of
  facts. Check every claim in it against what the product does.
- Offer at most three variants, each with the one-line reason it differs,
  shown as the reader will see them.
- A ruling he makes about one text is about that text. Record it in
  docs/decisions.md when it sets a rule, in his words.

## Hebrew beside code (order, not voice)

This applies to every Hebrew line an agent writes: chat replies, the
escalation block, a report. Latin identifiers inside a Hebrew sentence are
reordered on screen, and the sentence stops being readable.

**A line is either Hebrew or Latin, never both.** A file path, a function
name, a class, a flag, a command, a URL, an English term: move it out.

- Code facts go in a block of their own below the Hebrew, in English, as a
  fenced block or a table. The Hebrew says what happened; the block says
  with what.
- Refer to the thing in Hebrew instead of naming it: "מסך הכניסה", "הודעת
  התקלה", "רשימת המסמכים".
- Options are lettered א / ב / ג, each on its own line. Never `A)`.
- The escalation block keeps its four parts with Hebrew labels: "האפשרויות",
  "ההמלצה שלי", "מה חסום".
- Lead with the question in ONE sentence, before any argument.
- Numbers and punctuation beside Latin are the worst offenders: a time or a
  size inside a Hebrew sentence is usually fine; the same number in brackets
  next to an identifier is not.

The test is cheap: read the rendered line right to left and check the words
arrive in the order you wrote them. If a token jumped, take it out of the
sentence.

On the page the same problem is solved in code: a file name or other
Latin value shown inside Hebrew is isolated (the page already does this for
document names). A new mixed string gets the same treatment, and a browser
check at 320px.
