import assert from "node:assert/strict";
import { test } from "node:test";
import { createVoiceWorker } from "../app/voice/worker.mjs";

test("voice worker is lazy (zero processes started until explicitly warmed) and tears down cleanly", async () => {
  let started = 0;
  let stopped = 0;
  const worker = createVoiceWorker({
    spawnBackend: async () => {
      started += 1;
      return {
        transcribe: async () => ({ text: "hello eve", ms: 42 }),
        speak: async () => ({ ok: true, engine: "piper", ms: 100 }),
        dispose: async () => { stopped += 1; },
      };
    },
  });

  assert.equal(worker.status().state, "idle");
  assert.equal(started, 0);

  await worker.warm();
  assert.equal(worker.status().state, "ready");
  assert.equal(started, 1);

  // Subsequent warm reuses existing warm worker
  await worker.warm();
  assert.equal(started, 1);

  const stt = await worker.transcribe("fake.wav");
  assert.equal(stt.ok, true);
  assert.equal(stt.text, "hello eve");

  await worker.dispose();
  assert.equal(worker.status().state, "stopped");
  assert.equal(stopped, 1);
});

test("voice worker falls back to Windows SAPI when Piper fails and enforces timeout/cancellation", async () => {
  let sapiCalls = 0;
  const worker = createVoiceWorker({
    requestTimeoutMs: 50,
    spawnBackend: async () => ({
      transcribe: async () => new Promise(resolve => setTimeout(() => resolve({ text: "late" }), 200)),
      speak: async () => { throw new Error("piper missing"); },
      dispose: async () => {},
    }),
    sapiFallback: async text => {
      sapiCalls += 1;
      return { ok: true, engine: "sapi", text };
    },
  });

  await worker.warm();
  const tts = await worker.speak("Ready");
  assert.equal(tts.ok, true);
  assert.equal(tts.engine, "sapi");
  assert.equal(sapiCalls, 1);

  const timedOut = await worker.transcribe("slow.wav");
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.reason, "timeout");

  const ac = new AbortController();
  ac.abort();
  const cancelled = await worker.transcribe("cancel.wav", { signal: ac.signal });
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.reason, "cancelled");

  await worker.dispose();
});

test("voice worker disposes late-resolving spawnBackend when dispose() races with warm()", async () => {
  let resolveSpawn;
  let lateDisposed = false;
  const worker = createVoiceWorker({
    spawnBackend: () => new Promise(resolve => {
      resolveSpawn = () => resolve({
        transcribe: async () => ({ text: "late" }),
        speak: async () => ({ ok: true }),
        dispose: async () => { lateDisposed = true; },
      });
    }),
  });

  const warmPromise = worker.warm();
  await worker.dispose();
  resolveSpawn();
  const warmRes = await warmPromise;

  assert.equal(warmRes.ok, false);
  assert.equal(warmRes.reason, "disposed");
  assert.equal(lateDisposed, true);
  assert.equal(worker.status().state, "stopped");
});
