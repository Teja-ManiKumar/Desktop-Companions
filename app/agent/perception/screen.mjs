import { createHash } from "node:crypto";

/**
 * Asynchronous capture-on-demand perception with SHA-256 deduplication,
 * sequence numbers, timestamps, and keep-latest backpressure.
 */
export function createScreenPerception({
  captureFn = null,
  clock = () => Date.now(),
} = {}) {
  let seq = 0;
  let lastHash = null;
  let lastFrame = null;
  let inFlight = null;

  async function capture(options = {}) {
    if (!captureFn) return { ok: false, reason: "capture-backend-unavailable" };
    if (inFlight) return inFlight;

    inFlight = (async () => {
      const t0 = performance.now();
      try {
        const raw = await captureFn(options);
        if (!raw || !raw.buffer) return { ok: false, reason: "empty-capture" };
        const buf = Buffer.isBuffer(raw.buffer) ? raw.buffer : Buffer.from(raw.buffer);
        const hash = createHash("sha256").update(buf).digest("hex");
        seq += 1;
        const changed = hash !== lastHash;
        lastHash = hash;
        const frame = {
          ok: true,
          seq,
          ts: clock(),
          hash,
          changed,
          width: raw.width ?? 0,
          height: raw.height ?? 0,
          bytes: buf.length,
          captureMs: Number((performance.now() - t0).toFixed(1)),
          buffer: buf,
        };
        lastFrame = frame;
        return frame;
      } catch (err) {
        return { ok: false, reason: err?.message ?? String(err) };
      } finally {
        inFlight = null;
      }
    })();

    return inFlight;
  }

  return {
    capture,
    latest: () => lastFrame,
    reset() { lastHash = null; lastFrame = null; },
  };
}
