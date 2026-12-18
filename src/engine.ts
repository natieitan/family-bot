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
  usage: { input: number; output: number };
  raw: unknown;
}

export type EngineErrorKind = "quota" | "busy" | "timeout" | "auth" | "bad_request" | "other";

export class EngineError extends Error {
  constructor(
    readonly engine: string,
    readonly kind: EngineErrorKind,
    readonly status?: number,
  ) {
    super(`${engine}: ${kind}${status ? ` (${status})` : ""}`);
  }
}

export interface Engine {
  /** "provider:model", as written in the chain setting. */
  readonly id: string;
  /** A last-resort model whose answers deserve a "please double-check" note. */
  readonly weak: boolean;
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

export class GeminiEngine implements Engine {
  readonly id: string;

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
      generationConfig: { maxOutputTokens: req.maxOutputTokens },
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

// --- the chain ---------------------------------------------------------------

export interface EngineKeys {
  GEMINI_API_KEY?: string;
}

/**
 * "gemini:gemini-3.5-flash,gemini:gemini-3.8-flash,~gemini:gemini-3.1-flash-lite"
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
    if (sep < 1 || !/^[A-Za-z0-9._-]+$/.test(model)) {
      log("chain_entry_invalid", { entry });
      continue;
    }
    if (provider === "gemini" && keys.GEMINI_API_KEY) engines.push(new GeminiEngine(model, keys.GEMINI_API_KEY, weak));
    else log("chain_entry_skipped", { entry });
  }
  return engines;
}

export class ChainExhausted extends Error {
  constructor(readonly failures: EngineError[]) {
    super(`all engines failed: ${failures.map((f) => f.message).join("; ") || "none configured"}`);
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
): Promise<{ value: T; engine: Engine }> {
  const failures: EngineError[] = [];
  for (const engine of engines) {
    const left = deadline - Date.now();
    if (left < 3000) break;
    try {
      return { value: await task(engine, Math.min(perAttemptMs, left)), engine };
    } catch (err) {
      if (!(err instanceof EngineError)) throw err;
      failures.push(err);
      log("engine_failed", { engine: err.engine, kind: err.kind, status: err.status });
    }
  }
  throw new ChainExhausted(failures);
}
