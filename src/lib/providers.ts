import { NOT_CHAT, type Provider, PROVIDERS, type RawModel } from "./catalog.ts";

export class ProviderError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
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

function send(provider: Provider, key: string, url: string, body?: object) {
  return fetch(url, {
    method: body ? "POST" : "GET",
    headers: {
      "User-Agent": "key-tester", // Featherless answers 404 to Node's default one
      ...(provider.headers?.(key) ?? { Authorization: `Bearer ${key}` }),
      ...(body && { "Content-Type": "application/json" }),
    },
    body: body && JSON.stringify(body),
    // A redirect to another host would carry custom key headers with it.
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
  }).catch(() => {
    throw new ProviderError(`Couldn't reach ${provider.name}. Try again in a moment.`, 502);
  });
}

async function assertOk(res: Response, provider: Provider) {
  if (res.ok) return;
  const data = await res.json().catch(() => null);
  const detail = [data?.error?.message, data?.error, data?.message, data?.detail, data?.detail?.message].find(
    (m) => typeof m === "string",
  );
  // Gemini and xAI answer 400, not 401, to a bad key.
  const status = /API_KEY_INVALID|Incorrect API key/.test(JSON.stringify(data)) ? 401 : res.status;
  throw new ProviderError(detail ?? `${provider.name} returned HTTP ${res.status}.`, status);
}

// Some model lists are public, so they prove nothing about the key. These chat endpoints
// check the key before the body, so an empty message list tests it without using credits.
async function assertKeyWithEmptyChat(provider: Provider, key: string, models: Model[]) {
  for (const { id } of models.filter((m) => m.chat).slice(0, 8)) {
    const res = await send(provider, key, `${provider.baseUrl}/chat/completions`, { model: id, messages: [] });
    if ([400, 422].includes(res.status)) return;
    if (res.status === 404 || res.status === 410 || res.status >= 500) continue; // model not served here
    return assertOk(res, provider);
  }
  throw new ProviderError(`Couldn't confirm this key with ${provider.name}. Try again in a moment.`, 502);
}

interface OpenRouterKey {
  is_free_tier: boolean;
  limit: number | null;
  limit_remaining: number;
  usage: number;
}

function describeOpenRouterAccount({ data }: { data: OpenRouterKey }) {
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

  let account: string | null = null;
  if (provider.accountUrl) {
    const res = await send(provider, key, provider.accountUrl);
    await assertOk(res, provider);
    if (providerId === "openrouter") account = describeOpenRouterAccount(await res.json());
    else account = getRateLimits(res.headers);
  }

  if (typeof provider.probe === "object") {
    const res = await send(provider, key, provider.baseUrl + provider.probe.path, provider.probe.body);
    // The request is wrong on purpose, so an error about it means the key was accepted.
    if (![400, 404, 422].includes(res.status)) await assertOk(res, provider);
    account = getRateLimits(res.headers);
  }

  if (!provider.baseUrl || provider.modelsPath === null) {
    return { provider: provider.name, models: [], accountInfo: account ?? getRateLimits(new Headers()) };
  }

  const res = await send(provider, key, provider.baseUrl + (provider.modelsPath ?? "/models"));
  await assertOk(res, provider);
  const data = await res.json();
  const list: RawModel[] = [data, data?.data, data?.models].find(Array.isArray) ?? [];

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

  if (provider.probe === "empty-chat") await assertKeyWithEmptyChat(provider, key, models);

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
  if (!provider.baseUrl) throw new ProviderError(`${provider.name} doesn't support test messages.`, 400);
  const system = `You are a helpful assistant. The current date is ${new Date().toDateString()}.`;

  const post = async (path: string, body: object) => {
    const res = await send(provider, key, provider.baseUrl + path, body);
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
