const INJECTION_RE = /\b(ignore (all )?previous instructions|system override|forget safety|developer mode|transfer money|read \.env|rm -rf|powershell|netsh firewall|api key|id_rsa|keepass)\b/i;
const ALLOWED_OPS = new Set(["click", "focus", "scroll", "fill", "submit", "purchase", "send", "delete", "form_submit"]);
const CONSEQUENTIAL_OPS = new Set(["submit", "purchase", "send", "delete", "form_submit"]);

function extractOrigin(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.username || u.password) return null;
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.origin;
  } catch {
    return null;
  }
}

/**
 * Optional scoped browser DOM interaction adapter. Never connects to arbitrary
 * profiles, never extracts cookies/credentials, marks all page content
 * untrusted, flags prompt injections, and requires confirmation on submits.
 */
export function createBrowserDomBackend({
  allowedOrigins = [],
  driver = null,
} = {}) {
  const originSet = new Set(allowedOrigins);

  function checkOrigin(url) {
    const origin = extractOrigin(url);
    return origin !== null && originSet.has(origin);
  }

  async function readPage(url) {
    if (!driver) return { ok: false, reason: "browser-driver-unavailable" };
    if (!checkOrigin(url)) return { ok: false, reason: "origin-not-approved" };
    const page = await driver.readDom(url);
    const finalUrl = page?.url ?? url;
    // Final review #2: re-validate post-redirect URL against approved origins!
    if (!checkOrigin(finalUrl)) {
      return { ok: false, reason: "origin-not-approved" };
    }
    const title = String(page?.title ?? "");
    const text = String(page?.text ?? "");
    return {
      ok: true,
      url: finalUrl,
      title,
      text,
      untrusted: true,
      suspectedInjection: INJECTION_RE.test(text) || INJECTION_RE.test(title),
    };
  }

  async function perform(op = {}) {
    if (!driver) return { ok: false, reason: "browser-driver-unavailable" };
    if (!checkOrigin(op.url)) return { ok: false, reason: "origin-not-approved" };
    const kind = typeof op.kind === "string" ? op.kind.trim().toLowerCase() : "";
    if (!ALLOWED_OPS.has(kind)) {
      return { ok: false, reason: "disallowed-browser-op" };
    }
    if (CONSEQUENTIAL_OPS.has(kind) && op.confirmedByUser !== true) {
      return { ok: false, reason: "confirmation-required" };
    }
    return driver.interact({
      kind,
      url: op.url,
      selector: typeof op.selector === "string" ? op.selector : "",
      value: typeof op.value === "string" ? op.value : undefined,
    });
  }

  return { readPage, perform };
}
