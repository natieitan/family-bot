// The cleaner that turns a model's Markdown into the plain text the page and Telegram show.
// It must never change a fact: codes, doses, times and phone numbers pass through untouched.

import { describe, expect, it } from "vitest";
import { plainText } from "../src/assistant";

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
