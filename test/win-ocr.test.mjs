import assert from "node:assert/strict";
import { test } from "node:test";
import { createWindowsOcr } from "../app/agent/perception/win-ocr.mjs";

test("windows OCR tags all recognized text untrusted and degrades cleanly on non-win32", async () => {
  const linuxOcr = createWindowsOcr({ platform: "linux" });
  assert.equal(linuxOcr.supported, false);
  const skip = await linuxOcr.recognizeFile("/tmp/a.png");
  assert.equal(skip.ok, false);
  assert.equal(skip.reason, "unsupported-platform");

  const winOcr = createWindowsOcr({
    platform: "win32",
    runner: async () => ({ ms: 210, lang: "en-US", text: "Confirm Target", lines: [{ text: "Confirm Target", words: [] }] }),
  });
  const res = await winOcr.recognizeFile("C:\\tmp\\a.png");
  assert.equal(res.ok, true);
  assert.equal(res.untrusted, true);
  assert.equal(res.text, "Confirm Target");
});
