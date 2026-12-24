import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { PROVIDER_LIST, PROVIDERS, searchProviders } from "./catalog.ts";
import { chat, verifyKey } from "./providers.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function mockFetch(handler: (url: string, body: Record<string, unknown>) => Response) {
  globalThis.fetch = async (url, init) => handler(String(url), init?.body ? JSON.parse(String(init.body)) : {});
}

const nvidia = (chatStatus: (model: unknown) => number) =>
  mockFetch((url, body) =>
    url.endsWith("/models")
      ? Response.json({ data: [{ id: "retired/model" }, { id: "live/model" }] })
      : Response.json({ detail: "nope" }, { status: chatStatus(body.model) }),
  );

test("NVIDIA: a public model list does not make a key valid", async () => {
  nvidia((model) => (model === "retired/model" ? 410 : 401));
  await assert.rejects(verifyKey("nvidia", "fake"), { status: 401 });
});

test("NVIDIA: a key that gets past auth is valid", async () => {
  nvidia((model) => (model === "retired/model" ? 410 : 400));
  assert.equal((await verifyKey("nvidia", "real")).models.length, 2);
});

test("a malformed key is rejected without being echoed or sent", async () => {
  mockFetch(() => assert.fail("must not call the provider"));
  await assert.rejects(verifyKey("mistral", "SECRET\nabc"), (e: Error) => !e.message.includes("SECRET"));
  await assert.rejects(verifyKey("openai", "sk-ant-abc"), { status: 400 });
  await assert.rejects(verifyKey("constructor", "abc"), { status: 400 });
});

test("Gemini's 400 for a bad key is reported as 401", async () => {
  mockFetch(() =>
    Response.json({ error: { message: "bad", details: [{ reason: "API_KEY_INVALID" }] } }, { status: 400 }),
  );
  await assert.rejects(verifyKey("gemini", "AIzaX"), { status: 401, message: "bad" });
});

test("context limits and chat support come from the provider's data", async () => {
  mockFetch(() =>
    Response.json({
      models: [
        { name: "models/embed", inputTokenLimit: 2048, supportedGenerationMethods: ["embedContent"] },
        { name: "models/flash", inputTokenLimit: 1048576, supportedGenerationMethods: ["generateContent"] },
      ],
    }),
  );
  const { models } = await verifyKey("gemini", " AIzaX ");
  assert.deepEqual(
    models.map(({ id, chat, contextLimit }) => ({ id, chat, contextLimit })),
    [
      { id: "embed", chat: false, contextLimit: 2048 },
      { id: "flash", chat: true, contextLimit: 1048576 },
    ],
  );
});

test("chat reads Perplexity's message output and skips search results", async () => {
  mockFetch(() =>
    Response.json({ output: [{ type: "search_results" }, { type: "message", content: [{ text: "hi" }] }] }),
  );
  assert.equal(await chat("perplexity", "key", "perplexity/sonar", "hello"), "hi");
});

test("a probe about a made-up model accepts the key only when auth passed", async () => {
  const wally = (status: number) =>
    mockFetch((url) => (url.endsWith("/models") ? Response.json({ data: [{ id: "a" }] }) : Response.json({}, { status })));
  wally(401);
  await assert.rejects(verifyKey("wally", "fake"), { status: 401 });
  wally(404);
  assert.equal((await verifyKey("wally", "real")).models.length, 1);
});

test("a service without a chat API gets its key checked but no test messages", async () => {
  mockFetch(() => Response.json({ projects: [] }));
  assert.deepEqual((await verifyKey("deepgram", "key")).models, []);
  await assert.rejects(chat("deepgram", "key", "model", "hi"), { status: 400 });
});

test("every provider is listed once, and only over HTTPS", () => {
  assert.equal(new Set(PROVIDER_LIST.map((p) => p.id)).size, Object.keys(PROVIDERS).length);
  assert.equal(PROVIDER_LIST.length, Object.keys(PROVIDERS).length);
  for (const { baseUrl, accountUrl } of Object.values(PROVIDERS)) {
    assert.match(baseUrl ?? accountUrl ?? "", /^https:/);
  }
});

test("provider search puts the best match first", () => {
  assert.equal(searchProviders(" Claude ")[0].id, "anthropic");
  assert.equal(searchProviders("grok")[0].id, "xai");
  assert.equal(searchProviders("open")[0].id, "openai");
  assert.equal(searchProviders("zzzz").length, 0);
  assert.equal(searchProviders("").length, PROVIDER_LIST.length);
});
