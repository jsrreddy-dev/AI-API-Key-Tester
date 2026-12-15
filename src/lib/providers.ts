export class ProviderError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

// The fields we read from the providers' model lists. Each provider sends a subset.
interface RawModel {
  id?: string;
  name?: string;
  type?: string;
  context_window?: number;
  context_length?: number;
  max_context_length?: number;
  max_input_tokens?: number;
  inputTokenLimit?: number;
  endpoints?: string[];
  supportedGenerationMethods?: string[];
  capabilities?: { completion_chat?: boolean };
}

export interface Model {
  id: string;
  chat: boolean;
  contextLimit: number | null;
  details: RawModel;
}

export interface VerifyResult {
  provider: string;
  models: Model[];
  accountInfo: string;
}

interface Provider {
  name: string;
  baseUrl: string;
  modelsPath?: string;
  keyFormat?: RegExp;
  keyHint?: string;
  headers?: (key: string) => Record<string, string>;
  canChat?: (model: RawModel) => boolean;
}

const NOT_CHAT = /embed|whisper|tts|transcribe|audio|realtime|image|dall-e|sora|moderation|guard|safety|detector|clip|translate|davinci|babbage/i;

const PROVIDERS: Record<string, Provider> = {
  openai: {
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    keyFormat: /^sk-(?!ant-|or-)/,
    keyHint: "OpenAI keys start with 'sk-' (not 'sk-ant-' or 'sk-or-').",
    canChat: (m) => /^(gpt|chatgpt|o\d)(?!.*-instruct)/.test(m.id ?? "") && !NOT_CHAT.test(m.id ?? ""),
  },
  anthropic: {
    name: "Anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    modelsPath: "/models?limit=1000",
    keyFormat: /^sk-ant-/,
    keyHint: "Anthropic keys start with 'sk-ant-'.",
    headers: (key) => ({ "x-api-key": key, "anthropic-version": "2023-06-01" }),
  },
  gemini: {
    name: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    modelsPath: "/models?pageSize=1000",
    keyFormat: /^(AIza|AQ\.)/,
    keyHint: "Gemini keys start with 'AIza' or 'AQ.'.",
    headers: (key) => ({ "x-goog-api-key": key }),
    canChat: (m) => m.supportedGenerationMethods?.includes("generateContent") ?? false,
  },
  groq: {
    name: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    keyFormat: /^gsk_/,
    keyHint: "Groq keys start with 'gsk_'.",
  },
  mistral: {
    name: "Mistral AI",
    baseUrl: "https://api.mistral.ai/v1",
    canChat: (m) => m.capabilities?.completion_chat ?? true,
  },
  nvidia: { name: "NVIDIA", baseUrl: "https://integrate.api.nvidia.com/v1" },
  cohere: {
    name: "Cohere",
    baseUrl: "https://api.cohere.com/v1",
    modelsPath: "/models?page_size=1000",
    keyFormat: /^.{30,}$/,
    keyHint: "Cohere keys are at least 30 characters long.",
    canChat: (m) => m.endpoints?.includes("chat") ?? false,
  },
  perplexity: { name: "Perplexity", baseUrl: "https://api.perplexity.ai/v1" },
  together: {
    name: "Together AI",
    baseUrl: "https://api.together.xyz/v1",
    canChat: (m) => m.type === "chat",
  },
  openrouter: { name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
};

function prepare(providerId: string, rawKey: unknown) {
  if (!Object.hasOwn(PROVIDERS, providerId)) throw new ProviderError("Unsupported provider.", 400);
  const provider = PROVIDERS[providerId];
  const key = typeof rawKey === "string" ? rawKey.trim() : "";
  if (!key) throw new ProviderError("API key is required.", 400);
  // fetch() quotes an invalid header value, i.e. the key itself, in its error message.
  if (!/^[\x21-\x7e]+$/.test(key)) {
    throw new ProviderError("The key contains spaces or unsupported characters. Copy it again.", 400);
  }
  if (provider.keyFormat && !provider.keyFormat.test(key)) {
    throw new ProviderError(provider.keyHint ?? "Unexpected key format.", 400);
  }
  return { provider, key };
}

function send(provider: Provider, key: string, path: string, body?: object) {
  return fetch(provider.baseUrl + path, {
    method: body ? "POST" : "GET",
    headers: {
      ...(provider.headers?.(key) ?? { Authorization: `Bearer ${key}` }),
      ...(body && { "Content-Type": "application/json" }),
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  }).catch(() => {
    throw new ProviderError(`Couldn't reach ${provider.name}. Try again in a moment.`, 502);
  });
}

async function assertOk(res: Response, provider: Provider) {
  if (res.ok) return;
  const data = await res.json().catch(() => null);
  const detail = [data?.error?.message, data?.error, data?.message, data?.detail].find((m) => typeof m === "string");
  // Gemini answers 400, not 401, to a bad key.
  const status = JSON.stringify(data)?.includes("API_KEY_INVALID") ? 401 : res.status;
  throw new ProviderError(detail ?? `${provider.name} returned HTTP ${res.status}.`, status);
}

// NVIDIA's model list is public, so it proves nothing about the key. Its chat endpoint
// checks the key before the body, so an empty message list tests it without using credits.
async function assertNvidiaKey(provider: Provider, key: string, models: Model[]) {
  for (const { id } of models.filter((m) => m.chat).slice(0, 8)) {
    const res = await send(provider, key, "/chat/completions", { model: id, messages: [] });
    if ([400, 422].includes(res.status)) return;
    if (res.status === 404 || res.status === 410 || res.status >= 500) continue; // model not served here
    return assertOk(res, provider);
  }
  throw new ProviderError("Couldn't confirm this key with NVIDIA. Try again in a moment.", 502);
}

async function getOpenRouterAccount(provider: Provider, key: string) {
  const res = await send(provider, key, "/key");
  await assertOk(res, provider);
  const { data } = await res.json();
  const tier = `Tier: ${data.is_free_tier ? "Free" : "Paid"}`;
  return data.limit == null
    ? `Usage: $${data.usage.toFixed(4)} (no limit set)\n${tier}`
    : `$${data.limit_remaining.toFixed(4)} remaining of $${data.limit} key limit\n${tier}`;
}

function getRateLimits(headers: Headers) {
  const requests = headers.get("x-ratelimit-limit-requests") ?? headers.get("anthropic-ratelimit-requests-limit");
  const tokens = headers.get("x-ratelimit-limit-tokens");
  const limits = [requests && `${requests} requests`, tokens && `${tokens} tokens`].filter(Boolean);
  return limits.length ? `Rate limit: ${limits.join(", ")}` : "No usage or limits reported by this provider.";
}

export async function verifyKey(providerId: string, rawKey: unknown): Promise<VerifyResult> {
  const { provider, key } = prepare(providerId, rawKey);

  // OpenRouter's model list is public too; its key endpoint is what checks the key.
  const account = providerId === "openrouter" ? await getOpenRouterAccount(provider, key) : null;

  const res = await send(provider, key, provider.modelsPath ?? "/models");
  await assertOk(res, provider);
  const data = await res.json();
  const list: RawModel[] = Array.isArray(data) ? data : (data.data ?? data.models ?? []);

  const models = list.map((m): Model => {
    const id = m.id ?? m.name?.replace("models/", "") ?? "unknown";
    return {
      id,
      chat: provider.canChat ? provider.canChat(m) : !NOT_CHAT.test(id),
      contextLimit:
        m.context_window ?? m.context_length ?? m.max_context_length ?? m.max_input_tokens ?? m.inputTokenLimit ?? null,
      details: m,
    };
  });

  if (providerId === "nvidia") await assertNvidiaKey(provider, key, models);

  return { provider: provider.name, models, accountInfo: account ?? getRateLimits(res.headers) };
}

const MAX_TOKENS = 1000;

interface TextPart {
  type?: string;
  text?: string;
}

const joinText = (parts: TextPart[] = []) => parts.map((p) => p.text ?? "").join("");

export async function chat(providerId: string, rawKey: unknown, model: string, message: string): Promise<string> {
  const { provider, key } = prepare(providerId, rawKey);
  const system = `You are a helpful assistant. The current date is ${new Date().toDateString()}.`;

  const post = async (path: string, body: object) => {
    const res = await send(provider, key, path, body);
    await assertOk(res, provider);
    return res.json();
  };

  switch (providerId) {
    case "anthropic": {
      const data = await post("/messages", {
        model,
        system,
        max_tokens: MAX_TOKENS,
        messages: [{ role: "user", content: message }],
      });
      return joinText(data.content);
    }
    case "gemini": {
      const data = await post(`/models/${encodeURIComponent(model)}:generateContent`, {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ parts: [{ text: message }] }],
      });
      return joinText(data.candidates?.[0]?.content?.parts);
    }
    case "cohere": {
      const data = await post("/chat", { model, preamble: system, message });
      return data.text ?? "";
    }
    case "perplexity": {
      const data = await post("/agent", { model, instructions: system, input: message, max_output_tokens: MAX_TOKENS });
      const output: { type: string; content?: TextPart[] }[] = data.output ?? [];
      return output.map((item) => (item.type === "message" ? joinText(item.content) : "")).join("");
    }
    default: {
      const data = await post("/chat/completions", {
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: message },
        ],
        // OpenAI's newer models reject max_tokens; the compatible APIs still expect it.
        [providerId === "openai" ? "max_completion_tokens" : "max_tokens"]: MAX_TOKENS,
      });
      return data.choices?.[0]?.message?.content ?? "";
    }
  }
}

export function errorResponse(error: unknown) {
  if (error instanceof ProviderError) return Response.json({ error: error.message }, { status: error.status });
  // Unexpected errors are not echoed: they could contain request data.
  console.error("Unexpected provider error:", error instanceof Error ? error.name : "unknown");
  return Response.json({ error: "Something went wrong. Try again in a moment." }, { status: 500 });
}
