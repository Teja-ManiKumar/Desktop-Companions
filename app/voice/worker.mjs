const DEFAULT_TIMEOUT_MS = 15_000;

function withTimeoutAndAbort(promise, timeoutMs, signal) {
  if (signal?.aborted) {
    return Promise.resolve({ ok: false, reason: "cancelled" });
  }
  return new Promise(resolve => {
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = () => finish({ ok: false, reason: "cancelled" });
    const timer = setTimeout(() => finish({ ok: false, reason: "timeout" }), timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    signal?.addEventListener("abort", onAbort, { once: true });

    Promise.resolve(promise).then(
      val => finish({ ok: true, ...val }),
      err => finish({ ok: false, reason: err?.message ?? String(err) }),
    );
  });
}

/**
 * Lazy, warm voice worker adapter.
 * Defaults: Whisper Tiny (int8 CPU) for STT + Piper en_US-lessac-low for TTS,
 * with Windows SAPI as zero-download fallback. Starts zero processes in Classic mode.
 */
export function createVoiceWorker({
  sttModel = "tiny",
  ttsVoice = "en_US-lessac-low",
  requestTimeoutMs = DEFAULT_TIMEOUT_MS,
  spawnBackend = null,
  sapiFallback = null,
} = {}) {
  let state = "idle";
  let backend = null;
  let warmPromise = null;
  let lastError = null;
  let generation = 0;

  async function warm() {
    if (backend && state === "ready") return { ok: true, state };
    if (warmPromise) return warmPromise;
    if (!spawnBackend) {
      state = "error";
      lastError = "no-voice-backend-configured";
      return { ok: false, reason: lastError };
    }
    const myGen = ++generation;
    state = "warming";
    warmPromise = (async () => {
      try {
        const spawned = await spawnBackend({ sttModel, ttsVoice });
        // Security #9: dispose late-resolving worker if dispose() raced with warm().
        if (myGen !== generation) {
          try { await spawned?.dispose?.(); } catch {}
          return { ok: false, reason: "disposed" };
        }
        backend = spawned;
        state = "ready";
        lastError = null;
        return { ok: true, state, sttModel, ttsVoice };
      } catch (err) {
        if (myGen !== generation) {
          return { ok: false, reason: "disposed" };
        }
        backend = null;
        state = "error";
        lastError = err?.message ?? String(err);
        return { ok: false, reason: lastError };
      } finally {
        if (myGen === generation) warmPromise = null;
      }
    })();
    return warmPromise;
  }

  async function transcribe(audioPath, { signal, timeoutMs = requestTimeoutMs } = {}) {
    if (signal?.aborted) return { ok: false, reason: "cancelled" };
    if (!backend || state !== "ready") {
      const w = await warm();
      if (!w.ok) return w;
    }
    return withTimeoutAndAbort(backend.transcribe(audioPath, { signal }), timeoutMs, signal);
  }

  async function speak(text, { signal, timeoutMs = requestTimeoutMs } = {}) {
    if (signal?.aborted) return { ok: false, reason: "cancelled" };
    if (backend && state === "ready") {
      const res = await withTimeoutAndAbort(backend.speak(text, { signal }), timeoutMs, signal);
      if (res.ok || res.reason === "cancelled") return res;
      lastError = res.reason;
    }
    if (sapiFallback) {
      return withTimeoutAndAbort(sapiFallback(text, { signal }), timeoutMs, signal);
    }
    return { ok: false, reason: lastError ?? "tts-unavailable" };
  }

  async function dispose() {
    generation += 1;
    warmPromise = null;
    const active = backend;
    backend = null;
    state = "stopping";
    try {
      await active?.dispose?.();
    } finally {
      state = "stopped";
    }
  }

  return {
    warm,
    transcribe,
    speak,
    dispose,
    status: () => ({ state, sttModel, ttsVoice, lastError }),
  };
}
