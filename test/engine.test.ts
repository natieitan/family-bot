import { describe, expect, it } from "vitest";
import { ChainExhausted, EngineError, parseChain, WorkersAiEngine, type WorkersAiBinding } from "../src/engine";

const TOOL = { name: "create_reminder", description: "x", parameters: { type: "object", properties: {} } };
const base = { system: "sys", tools: [], maxOutputTokens: 100, timeoutMs: 1000 };

function binding(reply: unknown | ((model: string, input: any) => unknown)): WorkersAiBinding & { calls: { model: string; input: any }[] } {
  const calls: { model: string; input: any }[] = [];
  return {
    calls,
    async run(model, input) {
      calls.push({ model, input });
      const value = typeof reply === "function" ? (reply as any)(model, input) : reply;
      if (value instanceof Error) throw value;
      return value;
    },
  };
}

describe("WorkersAiEngine", () => {
  it("sends system, turns and tools in chat form and reads a chat-completion answer", async () => {
    const ai = binding({ choices: [{ message: { content: " 16:00 " }, finish_reason: "stop" }], usage: { prompt_tokens: 7, completion_tokens: 3 } });
    const engine = new WorkersAiEngine("@cf/google/gemma-4-26b-a4b-it", ai, false);
    const done = await engine.complete({ ...base, tools: [TOOL], turns: [{ role: "user", text: "מתי?" }] });
    expect(done).toMatchObject({ text: "16:00", calls: [], stop: "end", usage: { input: 7, output: 3 } });
    expect(ai.calls[0]!.model).toBe("@cf/google/gemma-4-26b-a4b-it");
    expect(ai.calls[0]!.input.messages).toEqual([{ role: "system", content: "sys" }, { role: "user", content: "מתי?" }]);
    expect(ai.calls[0]!.input.tools[0]).toEqual({ type: "function", function: TOOL });
  });

  it("reads tool calls, and replays them with their results on the next round", async () => {
    const ai = binding({ choices: [{ message: { content: null, tool_calls: [{ id: "t1", type: "function", function: { name: "create_reminder", arguments: "{\"time\":\"07:30\"}" } }] } }] });
    const engine = new WorkersAiEngine("m", ai, false);
    const first = await engine.complete({ ...base, tools: [TOOL], turns: [{ role: "user", text: "תזכיר" }] });
    expect(first.stop).toBe("tools");
    expect(first.calls).toEqual([{ id: "t1", name: "create_reminder", input: { time: "07:30" } }]);

    await engine.complete({
      ...base,
      turns: [
        { role: "user", text: "תזכיר" },
        { role: "assistant", text: "", calls: first.calls },
        { role: "tool", results: [{ id: "t1", name: "create_reminder", content: "Created.", isError: false }] },
      ],
    }).catch(() => undefined);
    const sent = ai.calls[1]!.input.messages;
    expect(sent[2]).toEqual({ role: "assistant", content: "", tool_calls: [{ id: "t1", type: "function", function: { name: "create_reminder", arguments: "{\"time\":\"07:30\"}" } }] });
    expect(sent[3]).toEqual({ role: "tool", tool_call_id: "t1", name: "create_reminder", content: "Created." });
  });

  it("also reads the older answer shape, and survives arguments that are not valid JSON", async () => {
    const engine = new WorkersAiEngine("m", binding({ response: "שלום", tool_calls: [] }), false);
    expect((await engine.complete({ ...base, turns: [{ role: "user", text: "x" }] })).text).toBe("שלום");
    const odd = new WorkersAiEngine("m", binding({ tool_calls: [{ name: "list_reminders", arguments: "{oops" }] }), false);
    expect((await odd.complete({ ...base, turns: [{ role: "user", text: "x" }] })).calls[0]!.input).toEqual({});
  });

  it("turns the platform's failures into errors the chain can act on", async () => {
    const kind = async (reply: unknown) => {
      try {
        await new WorkersAiEngine("m", binding(reply), false).complete({ ...base, turns: [{ role: "user", text: "x" }] });
        return "no error";
      } catch (err) {
        return err instanceof EngineError ? err.kind : "not an EngineError";
      }
    };
    expect(await kind(new Error("4006: you have used up your daily free allocation of 10,000 neurons"))).toBe("quota");
    expect(await kind(new Error("3040: Capacity temporarily exceeded"))).toBe("busy");
    expect(await kind(new Error("Model has been deprecated"))).toBe("bad_request");
    expect(await kind({ choices: [{ message: { content: "" } }] })).toBe("other");
    expect(await kind(new Promise(() => undefined))).toBe("timeout");
  });

  it("knows a used-up daily allowance from a passing refusal", async () => {
    const fail = async (message: string) => {
      try {
        await new WorkersAiEngine("m", binding(new Error(message)), false).complete({ ...base, turns: [{ role: "user", text: "x" }] });
      } catch (err) {
        return err as EngineError;
      }
      throw new Error("no error");
    };
    const spent = await fail("4006: you have used up your daily free allocation of 10,000 neurons");
    const slowDown = await fail("429: rate limit exceeded, slow down");
    const full = await fail("3040: Capacity temporarily exceeded");
    expect([spent.spent, slowDown.spent, full.spent]).toEqual([true, false, false]);
    // "Back after the reset" is said only when every engine is out; one that is merely busy means "try again".
    expect(new ChainExhausted([spent, spent]).allowanceSpent).toBe(true);
    expect(new ChainExhausted([spent, full]).allowanceSpent).toBe(false);
    expect(new ChainExhausted([slowDown]).allowanceSpent).toBe(false);
    expect(new ChainExhausted([]).allowanceSpent).toBe(false);
  });

  it("asks for prefix caching, and drops the option for good if the platform refuses it", async () => {
    WorkersAiEngine.affinityRefused = false;
    const seen: (string | undefined)[] = [];
    const picky: WorkersAiBinding = {
      run: async (_model, _input, options) => {
        seen.push(options?.extraHeaders?.["x-session-affinity"]);
        if (options) throw new Error("unknown option extraHeaders");
        return { choices: [{ message: { content: "שלום" } }], usage: { prompt_tokens: 9000, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 8000 } } };
      },
    };
    const engine = new WorkersAiEngine("m", picky, false);
    const first = await engine.complete({ ...base, turns: [{ role: "user", text: "x" }] });
    expect(first.text).toBe("שלום");
    expect(first.usage.cached).toBe(8000);
    await engine.complete({ ...base, turns: [{ role: "user", text: "y" }] });
    // Tried with the option once, repeated without it, and never sent it again.
    expect(seen).toEqual(["family-bot", undefined, undefined]);
    WorkersAiEngine.affinityRefused = false;
  });

  it("refuses a file, which these models cannot read", async () => {
    const engine = new WorkersAiEngine("m", binding({ response: "x" }), false);
    await expect(engine.complete({ ...base, turns: [{ role: "user", text: "x", files: [{ mimeType: "application/pdf", data: "AA==" }] }] })).rejects.toMatchObject({ kind: "bad_request" });
  });
});

describe("parseChain", () => {
  it("builds engines in order, marks the last resort, and skips providers that are not available", () => {
    const ai = binding({});
    const spec = "workers-ai:@cf/google/gemma-4-26b-a4b-it, gemini:gemini-3.5-flash, ~workers-ai:@cf/meta/llama-4-scout, nonsense, other:model";
    expect(parseChain(spec, { AI: ai }).map((e) => [e.id, e.weak])).toEqual([
      ["workers-ai:@cf/google/gemma-4-26b-a4b-it", false],
      ["workers-ai:@cf/meta/llama-4-scout", true],
    ]);
    expect(parseChain(spec, { GEMINI_API_KEY: "k" }).map((e) => e.id)).toEqual(["gemini:gemini-3.5-flash"]);
    expect(parseChain(spec, {})).toEqual([]);
  });

  it("rejects model names that do not fit their provider, so a name cannot steer a request elsewhere", () => {
    const keys = { AI: binding({}), GEMINI_API_KEY: "k" };
    expect(parseChain("gemini:../../v1/other, gemini:@cf/x/y, workers-ai:gemma, workers-ai:@cf/a/../b", keys)).toEqual([]);
  });
});
