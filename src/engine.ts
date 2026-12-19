// Language-model engines behind one small interface, and the fallback chain
// that tries them in order. Free tiers are slow and sometimes refuse; the chain
// is what turns "sometimes available" into "answers".

import { log } from "./util";

export interface ToolDef {
  name: string;
  description: string;
  /** JSON Schema for the arguments object. */
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ToolResult {
  id: string;
  name: string;
  content: string;
  isError: boolean;
}

export interface FilePart {
  mimeType: string;
  /** Base64, no line breaks. */
  data: string;
}

export type Turn =
  | { role: "user"; text: string; files?: FilePart[] }
  /** `raw` is the engine's own form of the turn, replayed untouched to the same engine. */
  | { role: "assistant"; text: string; calls: ToolCall[]; raw?: unknown }
  | { role: "tool"; results: ToolResult[] };

export interface CompletionRequest {
  system: string;
  turns: Turn[];
  tools: ToolDef[];
  maxOutputTokens: number;
  timeoutMs: number;
}

export interface Completion {
  text: string;
  calls: ToolCall[];
  /** end: finished · tools: wants tool results · length: cut off · blocked: the provider refused the content. */
  stop: "end" | "tools" | "length" | "blocked";
  usage: { input: number; output: number; cached?: number };
  raw: unknown;
}

/** The pause before the busy engines of a chain are asked a second time. */
const BUSY_RETRY_WAIT = 2000;

export type EngineErrorKind = "quota" | "busy" | "timeout" | "auth" | "bad_request" | "other";

export class EngineError extends Error {
  constructor(
    readonly engine: string,
    readonly kind: EngineErrorKind,
    readonly status?: number,
    /** True only when the provider said its free daily allowance is used up, not merely "slow down". */
    readonly spent = false,
  ) {
    super(`${engine}: ${kind}${status ? ` (${status})` : ""}`);
  }
}

export interface Engine {
  /** "provider:model", as written in the chain setting. */
  readonly id: string;
  /** A last-resort model whose answers deserve a "please double-check" note. */
  readonly weak: boolean;
  /** Whether the model can be handed a PDF itself, not just text. */
  readonly readsFiles: boolean;
  complete(req: CompletionRequest): Promise<Completion>;
}

// --- Gemini (Google AI Studio key; the free tier needs no payment method) ----

interface GeminiPart {
  text?: string;
  thought?: boolean;
  functionCall?: { name: string; args?: Record<string, unknown>; id?: string };
  functionResponse?: { name: string; response: Record<string, unknown>; id?: string };
  inlineData?: { mimeType: string; data: string };
}

interface GeminiContent {
  role: "user" | "model";
  parts: GeminiPart[];
}

/** Gemini's function declarations take a subset of JSON Schema; drop what it rejects. */
function geminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(geminiSchema);
  if (!schema || typeof schema !== "object") return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "additionalProperties") continue;
    out[key] = geminiSchema(value);
  }
  return out;
}

/** Tokens a "lite" Gemini model may spend reasoning before it answers. */
const LITE_THINKING_BUDGET = 1024;

export class GeminiEngine implements Engine {
  readonly id: string;
  readonly readsFiles = true;

  constructor(
    private readonly model: string,
    private readonly apiKey: string,
    readonly weak: boolean,
    private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init),
  ) {
    this.id = `gemini:${model}`;
  }

  private toContents(turns: Turn[]): GeminiContent[] {
    return turns.map((turn): GeminiContent => {
      if (turn.role === "user") {
        return {
          role: "user",
          // Files first, then the text that refers to them.
          parts: [...(turn.files ?? []).map((f) => ({ inlineData: { mimeType: f.mimeType, data: f.data } })), { text: turn.text }],
        };
      }
      if (turn.role === "assistant") {
        // Our own earlier output goes back exactly as received: it can carry provider-side reasoning tokens.
        if (turn.raw && typeof turn.raw === "object" && "parts" in turn.raw) return turn.raw as GeminiContent;
        return {
          role: "model",
          parts: [
            ...(turn.text ? [{ text: turn.text }] : []),
            ...turn.calls.map((c) => ({ functionCall: { name: c.name, args: c.input } })),
          ],
        };
      }
      return {
        role: "user",
        parts: turn.results.map((r) => ({
          functionResponse: { name: r.name, response: r.isError ? { error: r.content } : { result: r.content } },
        })),
      };
    });
  }

  async complete(req: CompletionRequest): Promise<Completion> {
    const body: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: req.system }] },
      contents: this.toContents(req.turns),
      // The "lite" models answer without thinking unless told to, and then get wrong exactly the
      // questions that need two facts weighed ("he ate five minutes ago, may he take the pill?").
      // With a thinking budget they got all 34 test questions right (D26); never use them without it.
      generationConfig: {
        maxOutputTokens: req.maxOutputTokens,
        ...(/flash-lite/.test(this.model) ? { thinkingConfig: { thinkingBudget: LITE_THINKING_BUDGET } } : {}),
      },
    };
    if (req.tools.length) {
      body.tools = [
        { functionDeclarations: req.tools.map((t) => ({ name: t.name, description: t.description, parameters: geminiSchema(t.parameters) })) },
      ];
    }

    let res: Response;
    try {
      res = await this.fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`, {
        method: "POST",
        // The key travels in a header, never in the URL, so it cannot end up in a log line.
        headers: { "content-type": "application/json", "x-goog-api-key": this.apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(req.timeoutMs),
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      throw new EngineError(this.id, timedOut ? "timeout" : "other");
    }
    if (!res.ok) {
      // The provider's own short message says what to fix (a bad model name, a rejected key).
      // Only its first words are logged, so nothing from a document or a question can ride along.
      const raw = await res.text().catch(() => "");
      let detail = "";
      try {
        detail = String((JSON.parse(raw) as { error?: { message?: string; status?: string } }).error?.message ?? "");
      } catch {
        // not JSON: log nothing of it
      }
      detail = detail.replace(/\s+/g, " ").slice(0, 120);
      const invalidKey = raw.includes("API_KEY_INVALID");
      log("engine_http_error", { engine: this.id, status: res.status, detail });
      const kind: EngineErrorKind =
        res.status === 429 ? "quota"
        : res.status >= 500 ? "busy"
        // Google answers a wrong key with 400, not 401.
        : res.status === 401 || res.status === 403 || invalidKey ? "auth"
        : res.status === 400 || res.status === 404 ? "bad_request"
        : "other";
      throw new EngineError(this.id, kind, res.status);
    }

    const data = (await res.json()) as {
      candidates?: { content?: GeminiContent; finishReason?: string }[];
      promptFeedback?: { blockReason?: string };
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
    };
    const candidate = data.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    const text = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join("").trim();
    const calls = parts
      .filter((p) => p.functionCall)
      .map((p, i): ToolCall => ({ id: p.functionCall!.id ?? `call_${i}`, name: p.functionCall!.name, input: p.functionCall!.args ?? {} }));
    const finish = candidate?.finishReason ?? "";
    const stop: Completion["stop"] =
      calls.length ? "tools"
      : finish === "MAX_TOKENS" ? "length"
      : !candidate || data.promptFeedback?.blockReason || ["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII"].includes(finish) ? "blocked"
      : "end";
    // An empty, unblocked reply is a provider hiccup, not an answer.
    if (stop === "end" && !text) throw new EngineError(this.id, "other");
    return {
      text,
      calls,
      stop,
      usage: {
        input: data.usageMetadata?.promptTokenCount ?? 0,
        output: (data.usageMetadata?.candidatesTokenCount ?? 0) + (data.usageMetadata?.thoughtsTokenCount ?? 0),
      },
      raw: candidate?.content ?? { role: "model", parts: [] },
    };
  }
}

// --- Cloudflare Workers AI (runs in the bot's own account; no key, no payment method) ----

/** How many fail-then-succeed-without pairs it takes to stop sending the routing option. */
const AFFINITY_STRIKES = 3;

/** The part of the platform's AI binding this engine uses. */
export interface WorkersAiBinding {
  run(model: string, input: Record<string, unknown>, options?: { extraHeaders?: Record<string, string> }): Promise<unknown>;
}

interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
  name?: string;
}

function parseArguments(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object") return raw as Record<string, unknown>;
  try {
    const value = JSON.parse(String(raw ?? "{}")) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export class WorkersAiEngine implements Engine {
  readonly id: string;
  readonly readsFiles = false;

  constructor(
    private readonly model: string,
    private readonly ai: WorkersAiBinding,
    readonly weak: boolean,
  ) {
    this.id = `workers-ai:${model}`;
  }

  private toMessages(system: string, turns: Turn[]): ChatMessage[] {
    const messages: ChatMessage[] = [{ role: "system", content: system }];
    for (const turn of turns) {
      if (turn.role === "user") messages.push({ role: "user", content: turn.text });
      else if (turn.role === "assistant") {
        messages.push({
          role: "assistant",
          content: turn.text,
          ...(turn.calls.length
            ? { tool_calls: turn.calls.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: JSON.stringify(c.input) } })) }
            : {}),
        });
      } else {
        for (const r of turn.results) {
          messages.push({ role: "tool", tool_call_id: r.id, name: r.name, content: r.isError ? `Error: ${r.content}` : r.content });
        }
      }
    }
    return messages;
  }

  async complete(req: CompletionRequest): Promise<Completion> {
    // These models read text only; a file has to be turned into text before it gets here.
    if (req.turns.some((t) => t.role === "user" && t.files?.length)) throw new EngineError(this.id, "bad_request");
    const input: Record<string, unknown> = {
      messages: this.toMessages(req.system, req.turns),
      max_tokens: req.maxOutputTokens,
    };
    if (req.tools.length) {
      input.tools = req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
    }

    // The system prompt (instructions and documents) is the same for every question, so the
    // provider can reuse its work on that prefix when calls are routed alike. If the option is
    // ever refused, it is dropped for good and the call repeated without it: caching is a saving,
    // never a reason for the bot to stop answering.
    let raw: unknown;
    const started = Date.now();
    const withOption = WorkersAiEngine.affinityStrikes < AFFINITY_STRIKES;
    try {
      raw = await this.run(input, req.timeoutMs, withOption);
    } catch (err) {
      const maybeTheOption = err instanceof EngineError && withOption && (err.kind === "bad_request" || err.kind === "other");
      const left = req.timeoutMs - (Date.now() - started);
      if (!maybeTheOption || left < 3000) throw err;
      // Within the same time budget, not a fresh one.
      raw = await this.run(input, left, false);
      // One odd failure is not proof; the same pattern a few times is.
      WorkersAiEngine.affinityStrikes += 1;
      log("affinity_strike", { engine: this.id, strikes: WorkersAiEngine.affinityStrikes });
    }

    // Current models answer in the chat-completion shape; older ones with { response, tool_calls }.
    const data = (raw ?? {}) as {
      choices?: { message?: { content?: string | null; tool_calls?: { id?: string; function?: { name?: string; arguments?: unknown } }[] }; finish_reason?: string }[];
      response?: string | null;
      tool_calls?: { name?: string; arguments?: unknown }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
    };
    const choice = data.choices?.[0];
    const text = String(choice?.message?.content ?? data.response ?? "").trim();
    const calls: ToolCall[] = choice?.message?.tool_calls?.length
      ? choice.message.tool_calls.map((c, i) => ({ id: c.id ?? `call_${i}`, name: c.function?.name ?? "", input: parseArguments(c.function?.arguments) }))
      : (data.tool_calls ?? []).map((c, i) => ({ id: `call_${i}`, name: c.name ?? "", input: parseArguments(c.arguments) }));
    const stop: Completion["stop"] = calls.length ? "tools" : choice?.finish_reason === "length" ? "length" : "end";
    // An empty reply with nothing to do is a hiccup, not an answer: let the next engine try.
    if (stop !== "tools" && !text) throw new EngineError(this.id, "other");
    const cached = data.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    return { text, calls, stop, usage: { input: data.usage?.prompt_tokens ?? 0, output: data.usage?.completion_tokens ?? 0, ...(cached ? { cached } : {}) }, raw: null };
  }

  /** Times a call failed with the routing option and then worked without it. At the limit the option is no longer sent. */
  static affinityStrikes = 0;

  private async run(input: Record<string, unknown>, timeoutMs: number, affinity: boolean): Promise<unknown> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        affinity ? this.ai.run(this.model, input, { extraHeaders: { "x-session-affinity": "family-bot" } }) : this.ai.run(this.model, input),
        new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new EngineError(this.id, "timeout")), timeoutMs))),
      ]);
    } catch (err) {
      if (err instanceof EngineError) throw err;
      // The platform reports problems as text; only its first words are logged.
      const detail = String(err instanceof Error ? err.message : err).replace(/\s+/g, " ").slice(0, 120);
      log("engine_error", { engine: this.id, detail });
      // "4006: you have used up your daily free allocation": no retry helps until the daily reset.
      const spent = /daily free allocation|used up your daily|\b4006\b/i.test(detail);
      const kind: EngineErrorKind =
        /daily|allocation|quota|limit|429|4006/i.test(detail) ? "quota"
        : /deprecated|not found|no such model|5007|410|invalid|400/i.test(detail) ? "bad_request"
        : /capacity|overloaded|unavailable|timeout|3040|50\d/i.test(detail) ? "busy"
        : "other";
      throw new EngineError(this.id, kind, undefined, spent);
    } finally {
      clearTimeout(timer);
    }
  }
}

// --- the chain ---------------------------------------------------------------

export interface EngineKeys {
  GEMINI_API_KEY?: string;
  AI?: WorkersAiBinding;
}

/**
 * "workers-ai:@cf/google/gemma-4-26b-a4b-it,workers-ai:@cf/openai/gpt-oss-120b,~gemini:gemini-3.1-flash-lite"
 * A leading "~" marks a last-resort model. Entries whose provider has no key are skipped.
 */
export function parseChain(spec: string, keys: EngineKeys): Engine[] {
  const engines: Engine[] = [];
  for (const raw of spec.split(",").map((s) => s.trim()).filter(Boolean)) {
    const weak = raw.startsWith("~");
    const entry = weak ? raw.slice(1) : raw;
    const sep = entry.indexOf(":");
    const provider = entry.slice(0, sep);
    const model = entry.slice(sep + 1);
    // Each provider has its own shape of model name; a Gemini name becomes part of a URL, so it gets no slashes.
    const shape = provider === "workers-ai" ? /^@cf\/[A-Za-z0-9._\/-]+$/ : /^[A-Za-z0-9._-]+$/;
    if (sep < 1 || !shape.test(model) || model.includes("..")) {
      log("chain_entry_invalid", { entry });
      continue;
    }
    if (provider === "workers-ai" && keys.AI) engines.push(new WorkersAiEngine(model, keys.AI, weak));
    else if (provider === "gemini" && keys.GEMINI_API_KEY) engines.push(new GeminiEngine(model, keys.GEMINI_API_KEY, weak));
    else log("chain_entry_skipped", { entry });
  }
  return engines;
}

export class ChainExhausted extends Error {
  constructor(
    readonly failures: EngineError[],
    /** How many engines the chain holds; fewer failures than this means some were never tried. */
    readonly engines = failures.length,
  ) {
    super(`all engines failed: ${failures.map((f) => f.message).join("; ") || "none configured"}`);
  }
  /**
   * True when every engine that was tried said its daily allowance is used up. Only then is
   * "come back after the reset" the honest answer; one busy engine among them means "try again".
   */
  get allowanceSpent(): boolean {
    return this.failures.length > 0 && this.failures.length >= this.engines && this.failures.every((f) => f.spent);
  }
  /** True when a key was rejected or a request malformed: someone has to fix the setup. */
  get needsOwner(): boolean {
    return this.failures.length === 0 || this.failures.some((f) => f.kind === "auth" || f.kind === "bad_request");
  }
}

/**
 * Runs `task` on each engine in turn until one succeeds or the deadline passes.
 * `task` gets the time it may still use, so a slow engine cannot eat the whole budget.
 */
export async function withFallback<T>(
  engines: Engine[],
  deadline: number,
  perAttemptMs: number,
  task: (engine: Engine, timeoutMs: number) => Promise<T>,
  /** How long to wait before asking the merely busy engines once more. */
  retryWaitMs = BUSY_RETRY_WAIT,
): Promise<{ value: T; engine: Engine }> {
  // The latest failure of each engine, in chain order.
  const failures = new Map<Engine, EngineError>();
  let round = engines;
  for (let pass = 0; pass < 2 && round.length; pass++) {
    for (const engine of round) {
      const left = deadline - Date.now();
      if (left < 3000) break;
      try {
        return { value: await task(engine, Math.min(perAttemptMs, left)), engine };
      } catch (err) {
        if (!(err instanceof EngineError)) throw err;
        failures.set(engine, err);
        log("engine_failed", { engine: err.engine, kind: err.kind, status: err.status });
      }
    }
    // "Busy" passes in seconds (seen live: a provider's "high demand" refusal, D33), so those
    // engines get one more turn. A spent allowance, a refused key or a timeout would not change.
    round = engines.filter((e) => failures.get(e)?.kind === "busy");
    if (pass === 0 && round.length) {
      if (deadline - Date.now() < retryWaitMs + 3000) break;
      await new Promise((resolve) => setTimeout(resolve, retryWaitMs));
    }
  }
  throw new ChainExhausted(engines.flatMap((e) => failures.get(e) ?? []), engines.length);
}
