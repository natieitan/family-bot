// The cleaner that turns a model's Markdown into the plain text the page and Telegram show.
// It must never change a fact: codes, doses, times and phone numbers pass through untouched.

import { describe, expect, it } from "vitest";
import { answer, plainText } from "../src/assistant";
import { EngineError, type Completion, type CompletionRequest, type Engine } from "../src/engine";

describe("plainText", () => {
  it("removes the marks a model adds", () => {
    expect(plainText("**אקריזקס (כדור)**\n* מתחת ללשון\n## הערה")).toBe("אקריזקס (כדור)\n- מתחת ללשון\nהערה");
    expect(plainText("זה **חשוב** מאוד.")).toBe("זה חשוב מאוד.");
    expect(plainText("(**הערה**)")).toBe("(הערה)");
    expect(plainText("ב**שעה** 16:30")).toBe("בשעה 16:30");
    expect(plainText("קובץ `בית` כאן")).toBe("קובץ בית כאן");
    expect(plainText("> ציטוט מהמסמך")).toBe("ציטוט מהמסמך");
    expect(plainText("```\nשורה א\nשורה ב\n```")).toBe("שורה א\nשורה ב");
  });

  it("puts a Markdown link on a line of its own", () => {
    expect(plainText("המפה: [גוגל מפות](https://maps.example/a?b=1).")).toBe("המפה: גוגל מפות\nhttps://maps.example/a?b=1.");
    expect(plainText("[https://x.example/a](https://x.example/a)")).toBe("https://x.example/a");
  });

  it("leaves facts exactly as written", () => {
    for (const fact of [
      "קוד לשער: **1234#",
      "הפניית שיחות: **21*0501234567#",
      "חיוג מהיר: *6060",
      "2.5 מ\"ל, פעם ביום",
      "054-7434342",
      "09-8619854",
      "עד 16:30, עדיף 16:00",
      "https://x.example/?q=**a**&file=a_b__c",
      "# 2 בדלת",
      "3 * 4 כדורים",
      "a_b__c",
    ]) {
      expect(plainText(fact)).toBe(fact === "# 2 בדלת" ? "2 בדלת" : fact);
    }
  });

  it("stays fast on a hostile string", () => {
    const started = Date.now();
    plainText("**".repeat(60000) + "[".repeat(20000) + "`".repeat(20000));
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe("answer", () => {
  const toolRound: Completion = { text: "רושם תזכורת", calls: [{ id: "1", name: "list_reminders", input: {} }], stop: "tools", usage: { input: 1, output: 1 }, raw: null };
  const handlers = new Proxy({}, { get: () => () => "ok" }) as never;
  const engine = (complete: (req: CompletionRequest, round: number) => Promise<Completion>): Engine & { given: number[] } => {
    const given: number[] = [];
    return { id: "fake:m", weak: false, readsFiles: false, given, complete: (req) => (given.push(req.timeoutMs), complete(req, given.length)) };
  };

  it("counts the time given for the whole turn, and says so when a reminder turn is cut short", async () => {
    // The first round uses up the turn, so no second round starts with less than the floor left.
    const slow = engine(async () => (await new Promise((resolve) => setTimeout(resolve, 60)), toolRound));
    const cut = await answer({ engine: slow, system: "s", history: [], userText: "תזכיר לי", handlers, timeoutMs: 3050 });
    expect(slow.given).toEqual([3050]);
    expect(cut.text).toBe("רושם תזכורת\n\nלא הספקתי לסיים. כדאי לבדוק ב‑‎/reminders מה נשמר.");

    // With time to spare, the second round is given what is left, not the full time again.
    const quick = engine(async (_req, round) => (round === 1 ? toolRound : { ...toolRound, text: "נרשם", calls: [], stop: "end" }));
    expect((await answer({ engine: quick, system: "s", history: [], userText: "תזכיר לי", handlers, timeoutMs: 60_000 })).text).toBe("נרשם");
    expect(quick.given).toHaveLength(2);
    expect(quick.given[1]!).toBeLessThanOrEqual(60_000);
  });

  it("does not hand the question to another engine once a tool has run", async () => {
    const failing = engine(async (_req, round) => {
      if (round === 1) return toolRound;
      throw new EngineError("fake:m", "timeout");
    });
    const result = await answer({ engine: failing, system: "s", history: [], userText: "תזכיר לי", handlers, timeoutMs: 60_000 });
    expect(result.text).toContain("לא הספקתי לסיים");
    // Before any tool ran, a failure still goes up so the next engine can try.
    const dead = engine(async () => { throw new EngineError("fake:m", "busy"); });
    await expect(answer({ engine: dead, system: "s", history: [], userText: "שאלה", handlers, timeoutMs: 60_000 })).rejects.toBeInstanceOf(EngineError);
  });
});
