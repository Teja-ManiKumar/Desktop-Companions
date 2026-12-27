/**
 * Optional local Ollama client with strict timeouts, AbortSignal cancellation,
 * and safe fallback. Does NOT attempt to strip generated <think> tokens as a
 * latency hack — callers should select genuine non-thinking models (e.g.
 * qwen3-vl:2b-instruct) for low-latency visual or structured tasks.
 */
export function createLocalLlmClient({
  baseUrl = "http://127.0.0.1:11434",
  defaultModel = "qwen3:0.6b",
  timeoutMs = 30_000,
  numCtx = 2048,
  fetchFn = globalThis.fetch,
} = {}) {
  async function chat({
    model = defaultModel,
    messages,
    images = null,
    format = null,
    numPredict = 256,
    signal,
    requestTimeoutMs = timeoutMs,
  } = {}) {
    if (!Array.isArray(messages) || messages.length === 0) {
      return { ok: false, reason: "invalid-messages" };
    }
    if (signal?.aborted) return { ok: false, reason: "cancelled" };
    const ac = new AbortController();
    let timedOut = false;
    const onOuterAbort = () => ac.abort();
    signal?.addEventListener("abort", onOuterAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      ac.abort();
    }, requestTimeoutMs);
    if (typeof timer.unref === "function") timer.unref();

    const body = {
      model,
      messages: images
        ? messages.map((m, i) => (i === messages.length - 1 ? { ...m, images } : m))
        : messages,
      stream: false,
      options: { temperature: 0, num_ctx: numCtx, num_predict: numPredict },
    };
    if (format) body.format = format;

    const t0 = performance.now();
    try {
      const resp = await fetchFn(`${baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: ac.signal,
      });
      if (!resp.ok) {
        return { ok: false, reason: `http-${resp.status}` };
      }
      const data = await resp.json();
      return {
        ok: true,
        model,
        text: String(data?.message?.content ?? "").trim(),
        elapsedMs: Number((performance.now() - t0).toFixed(1)),
        evalTokens: data?.eval_count ?? 0,
      };
    } catch (err) {
      if (timedOut) return { ok: false, reason: "timeout" };
      if (signal?.aborted) return { ok: false, reason: "cancelled" };
      return { ok: false, reason: err?.message ?? String(err) };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onOuterAbort);
    }
  }

  async function listModels({ requestTimeoutMs = 1500 } = {}) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), requestTimeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    try {
      const resp = await fetchFn(`${baseUrl}/api/tags`, { signal: ac.signal });
      if (!resp.ok) return { ok: false, models: [], reason: `http-${resp.status}` };
      const data = await resp.json();
      const models = Array.isArray(data?.models) ? data.models.map(m => m.name).filter(Boolean) : [];
      return { ok: true, models };
    } catch (err) {
      return { ok: false, models: [], reason: err?.message ?? String(err) };
    } finally {
      clearTimeout(timer);
    }
  }

  return { chat, listModels };
}
