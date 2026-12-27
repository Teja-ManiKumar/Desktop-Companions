const SUPPORTED_PROVIDERS = new Set(["openai-realtime", "gemini-live"]);

/**
 * Optional BYOK cloud realtime adapter (OpenAI Realtime / Gemini Live).
 * Never embeds secrets in state/logs/config, enforces explicit cloud consent
 * and session/request spending caps, and stays strictly inert in Classic/local mode.
 */
export function createCloudRealtimeAdapter({
  provider = "openai-realtime",
  getCredential = async () => null,
  transport = null,
  maxRequests = 50,
  maxSessionMs = 15 * 60_000,
  clock = () => Date.now(),
} = {}) {
  let state = "idle";
  let sessionStartedAt = 0;
  let requestsUsed = 0;
  let apiKey = null; // held only in memory while session is active

  async function startSession({ userApprovedCloud = false } = {}) {
    if (!SUPPORTED_PROVIDERS.has(provider)) {
      return { ok: false, reason: "unsupported-provider" };
    }
    if (userApprovedCloud !== true) {
      return { ok: false, reason: "cloud-consent-required" };
    }
    const key = await getCredential(provider);
    if (typeof key !== "string" || key.trim().length === 0) {
      state = "unconfigured";
      return { ok: false, reason: "credential-missing" };
    }
    apiKey = key.trim();
    sessionStartedAt = clock();
    requestsUsed = 0;
    state = "active";
    return {
      ok: true,
      provider,
      state,
      networkActive: true,
      limits: { maxRequests, maxSessionMs },
    };
  }

  async function send(message, { signal } = {}) {
    if (state !== "active") return { ok: false, reason: "session-not-active" };
    if (signal?.aborted) return { ok: false, reason: "cancelled" };
    if (clock() - sessionStartedAt >= maxSessionMs) {
      await close();
      return { ok: false, reason: "session-time-limit" };
    }
    if (requestsUsed >= maxRequests) {
      return { ok: false, reason: "session-request-limit" };
    }
    if (!transport) return { ok: false, reason: "transport-not-configured" };
    requestsUsed += 1;
    try {
      const res = await transport({ provider, apiKey, message, signal });
      return { ok: true, ...res, requestsUsed, maxRequests };
    } catch (err) {
      return { ok: false, reason: err?.message ?? String(err) };
    }
  }

  async function close() {
    apiKey = null; // zero in-memory reference on close
    state = "closed";
    return { ok: true, state };
  }

  return {
    startSession,
    send,
    close,
    status: () => ({
      provider,
      state,
      networkActive: state === "active",
      requestsUsed,
      maxRequests,
    }),
  };
}
