import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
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
