"use client";

import { useRef, useState } from "react";
import { PROVIDER_LIST, searchProviders } from "@/lib/catalog";
import type { Model, VerifyResult } from "@/lib/providers";

const COLLAPSED_COUNT = 8;

interface RequestError {
  title: string;
  message: string;
}

function errorTitle(status: number) {
  if (status === 400) return "Check the key";
  if (status === 401) return "Invalid or expired key";
  if (status === 402) return "Out of credits";
  if (status === 403) return "Key rejected or lacks permission";
  if (status === 429) return "Rate limited or out of quota";
  return "Couldn't verify the key";
}

async function postJson(url: string, body: object) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => null);
  const data = await response?.json().catch(() => null);
  return {
    ok: Boolean(response?.ok && data),
    status: response?.status ?? 0,
    data,
    message: data?.error ?? "Couldn't reach the server. Check your connection and try again.",
  };
}

export default function Home() {
  const [provider, setProvider] = useState(PROVIDER_LIST[0]);
  const [providerQuery, setProviderQuery] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [error, setError] = useState<RequestError | null>(null);

  const [showAllModels, setShowAllModels] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [modelDetails, setModelDetails] = useState<Model | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  const [chatModel, setChatModel] = useState("");
  const [chatMessage, setChatMessage] = useState("");
  const [chatResponse, setChatResponse] = useState<{ model: string; text: string } | null>(null);
  const [isChatLoading, setIsChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  // A result belongs to one provider and key. Keeping it after either changes would let
  // the chat send this key to a different provider.
  const clearResult = () => {
    setResult(null);
    setError(null);
    setShowAllModels(false);
    setSearchQuery("");
    setChatMessage("");
    setChatResponse(null);
    setChatError(null);
  };

  const handleTestKey = async (e: React.FormEvent) => {
    e.preventDefault();
    clearResult();
    setIsLoading(true);
    const { ok, status, data, message } = await postJson(`/api/verify/${provider.id}`, { apiKey });
    if (ok) {
      const verified: VerifyResult = data;
      setResult(verified);
      setChatModel(verified.models.find((m) => m.chat)?.id ?? "");
    } else {
      setError({ title: errorTitle(status), message });
    }
    setIsLoading(false);
  };

  const handleChatTest = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsChatLoading(true);
    setChatError(null);
    setChatResponse(null);
    const { ok, data, message } = await postJson("/api/chat", {
      apiKey,
      provider: provider.id,
      model: chatModel,
      message: chatMessage,
    });
    if (ok) setChatResponse({ model: chatModel, text: data.response || "The model returned no text." });
    else setChatError(message);
    setIsChatLoading(false);
  };

  const openDetails = (model: Model) => {
    setModelDetails(model);
    dialogRef.current?.showModal();
  };

  const matchingProviders = searchProviders(providerQuery);
  const models = result?.models ?? [];
  const chatModels = models.filter((m) => m.chat);
  const filteredModels = models.filter((m) => m.id.toLowerCase().includes(searchQuery.toLowerCase()));
  const isCollapsible = !searchQuery && filteredModels.length > COLLAPSED_COUNT;
  const visibleModels = isCollapsible && !showAllModels ? filteredModels.slice(0, COLLAPSED_COUNT) : filteredModels;

  return (
    <main className="page">
      <header className="intro">
        <h1>AI API Key Tester</h1>
        <p>
          Check whether a key works, see which models it unlocks, and send a test message. Keys go only to the provider
          you pick and are never stored.
        </p>
      </header>

      <form className="panel" onSubmit={handleTestKey}>
        <fieldset disabled={isLoading || isChatLoading}>
          <legend>AI provider</legend>
          <input
            type="search"
            className="input"
            aria-label="Search providers"
            placeholder="Search providers"
            value={providerQuery}
            onChange={(e) => setProviderQuery(e.target.value)}
            onKeyDown={(e) => {
              // Enter would submit the form and send the key to the provider selected earlier.
              if (e.key === "Enter") e.preventDefault();
            }}
          />
          {/* Keyed by the query so a new search starts at the best match, not at the old scroll position. */}
          <div key={providerQuery} className="provider-list">
            {matchingProviders.length === 0 && <p className="muted">No providers match “{providerQuery}”.</p>}
            {matchingProviders.map((p) => (
              <label key={p.id} className="provider-card">
                <input
                  type="radio"
                  name="provider"
                  value={p.id}
                  checked={provider.id === p.id}
                  onChange={() => {
                    setProvider(p);
                    clearResult();
                  }}
                />
                {p.name}
              </label>
            ))}
          </div>

          <label htmlFor="apiKey" className="field-label">
            {provider.name} API key
          </label>
          <input
            id="apiKey"
            type="password"
            className="input"
            placeholder="Paste your key"
            value={apiKey}
            onChange={(e) => {
              setApiKey(e.target.value);
              clearResult();
            }}
            autoComplete="off"
            spellCheck="false"
          />

          <button type="submit" className="button" disabled={!apiKey.trim()}>
            {isLoading ? "Testing…" : "Test key"}
          </button>
        </fieldset>
      </form>

      <div aria-live="polite">
        {error && (
          <section className="panel reveal">
            <h2 className="status status-error">{error.title}</h2>
            <p className="wrap">{error.message}</p>
          </section>
        )}

        {result && (
          <section className="panel reveal">
            <div className="row">
              <h2 className="status status-success">Valid key</h2>
              <span className="muted">{result.provider}</span>
            </div>
            <p className="account">{result.accountInfo}</p>

            {models.length > 0 && (
              <div className="section">
                <div className="row">
                  <h3>
                    Models ({filteredModels.length}
                    {searchQuery && ` of ${models.length}`})
                  </h3>
                  <input
                    type="search"
                    aria-label="Search models"
                    placeholder="Search models"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="input input-search"
                  />
                </div>
                {filteredModels.length === 0 && <p className="muted">No models match “{searchQuery}”.</p>}
                <div className="chips">
                  {visibleModels.map((model) => (
                    <button key={model.id} type="button" className="chip" onClick={() => openDetails(model)}>
                      {model.id}
                    </button>
                  ))}
                  {isCollapsible && (
                    <button type="button" className="chip chip-toggle" onClick={() => setShowAllModels(!showAllModels)}>
                      {showAllModels ? "Show less" : `Show ${filteredModels.length - COLLAPSED_COUNT} more`}
                    </button>
                  )}
                </div>
              </div>
            )}

            {chatModels.length > 0 && (
              <div className="section">
                <h3>Send a test message</h3>
                <form onSubmit={handleChatTest}>
                  <fieldset className="chat-form" disabled={isChatLoading}>
                    <select
                      className="input"
                      aria-label="Chat model"
                      value={chatModel}
                      onChange={(e) => setChatModel(e.target.value)}
                    >
                      {chatModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.id}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      className="input"
                      aria-label="Message"
                      placeholder="Say hello"
                      value={chatMessage}
                      onChange={(e) => setChatMessage(e.target.value)}
                    />
                    <button type="submit" className="button" disabled={!chatMessage.trim()}>
                      {isChatLoading ? "Sending…" : "Send"}
                    </button>
                  </fieldset>
                </form>

                {chatError && <p className="reply reply-error wrap">{chatError}</p>}
                {chatResponse && (
                  <div className="reply wrap">
                    <strong>{chatResponse.model}</strong>
                    <p>{chatResponse.text}</p>
                  </div>
                )}
              </div>
            )}
          </section>
        )}
      </div>

      <dialog
        ref={dialogRef}
        aria-labelledby="model-title"
        onClick={(e) => {
          if (e.target === e.currentTarget) e.currentTarget.close();
        }}
      >
        {modelDetails && (
          <div className="dialog-body">
            <div className="row">
              <h2 id="model-title" className="wrap">
                {modelDetails.id}
              </h2>
              <button type="button" className="chip" onClick={() => dialogRef.current?.close()}>
                Close
              </button>
            </div>
            <p className="muted">
              Context limit:{" "}
              {modelDetails.contextLimit
                ? `${modelDetails.contextLimit.toLocaleString("en-US")} tokens`
                : "not reported by this provider"}
            </p>
            <pre>{JSON.stringify(modelDetails.details, null, 2)}</pre>
          </div>
        )}
      </dialog>

      <p className="provider-count">{PROVIDER_LIST.length} providers</p>
    </main>
  );
}
