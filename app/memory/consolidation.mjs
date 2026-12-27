import { createHash } from "node:crypto";

import { redactSensitive } from "../safety/privacy.mjs";
import { isUntrustedSource } from "./schemas.mjs";

const DAY_MS = 86_400_000;
const MIN_DECAYED_CONFIDENCE = 0.05;
const MAX_UNTRUSTED_CONFIDENCE = 0.4;

/**
 * Computes time-based exponential confidence decay for non-pinned memories.
 * Pinned memories never decay. Positive non-pinned memories floor at 0.05
 * without ever flooring upward above their initial confidence.
 */
export function computeDecayedConfidence({
  confidence,
  updatedAt,
  now = Date.now(),
  pinned = false,
  halfLifeDays = 30,
} = {}) {
  if (
    Buffer.isBuffer(confidence) ||
    ArrayBuffer.isView(confidence) ||
    confidence instanceof ArrayBuffer
  ) {
    throw new TypeError(
      "computeDecayedConfidence: confidence must be a finite number, not binary data",
    );
  }
  if (pinned === true) {
    return confidence;
  }
  const base =
    typeof confidence === "number" && Number.isFinite(confidence)
      ? confidence
      : 0;
  if (base <= 0) {
    return 0;
  }
  const ageMs = Math.max(0, now - updatedAt);
  const ageDays = ageMs / DAY_MS;
  const decayed = base * Math.pow(0.5, ageDays / halfLifeDays);
  return Math.min(base, Math.max(MIN_DECAYED_CONFIDENCE, decayed));
}

/**
 * Consolidates expired working entries into a redacted episodic summary linked
 * via derivation lineage (never promoting untrusted sources to trustedDirective),
 * marks those working entries as consolidated so later episodic sweeps never
 * resurrect them, preserves pinned and identity memories, and removes expired
 * non-pinned episodic entries older than maxEpisodicAgeDays (propagating deletions).
 */
export function consolidate({
  store,
  companionInstanceId,
  now = Date.now(),
  maxEpisodicAgeDays = 90,
} = {}) {
  if (!store || typeof store.exportAll !== "function") {
    throw new TypeError("consolidate: valid memory store required");
  }
  if (
    typeof companionInstanceId !== "string" ||
    companionInstanceId.trim().length === 0
  ) {
    throw new Error("ownership-denied");
  }

  const owned = store.exportAll(companionInstanceId, { includeShared: false });
  const byId = new Map(owned.map((entry) => [entry.id, entry]));

  const expiredWorking = owned.filter((entry) => {
    if (
      entry.type !== "working" ||
      entry.status !== "active" ||
      entry.pinned === true ||
      entry.consolidatedAt !== null && entry.consolidatedAt !== undefined ||
      entry.expiresAt === null ||
      entry.expiresAt > now
    ) {
      return false;
    }
    if (typeof store.getDerivations === "function") {
      const lineage = store.getDerivations(companionInstanceId, entry.id);
      if (lineage && lineage.derivedIds.length > 0) {
        const alreadyConsolidated = lineage.derivedIds.some((derivedId) => {
          const derived = byId.get(derivedId);
          return (
            derived &&
            derived.status === "active" &&
            derived.type === "episodic" &&
            derived.tags.includes("consolidated")
          );
        });
        if (alreadyConsolidated) {
          return false;
        }
      }
    }
    return true;
  });

  let summarized = 0;
  let createdSummaryId = null;
  if (expiredWorking.length > 0) {
    const sources = [];
    const sourceSet = new Set();
    let hasUntrusted = false;
    let confidenceSum = 0;
    const summaryLines = [];

    for (const entry of expiredWorking) {
      const source = String(entry.provenance?.source ?? "unknown");
      if (!sourceSet.has(source)) {
        sourceSet.add(source);
        sources.push(source);
      }
      if (isUntrustedSource(source)) {
        hasUntrusted = true;
      }
      confidenceSum += entry.confidence;
      summaryLines.push(`[${entry.key}] ${redactSensitive(entry.content)}`);
    }

    const avgConfidence = confidenceSum / expiredWorking.length;
    const summaryConfidence = hasUntrusted
      ? Math.min(avgConfidence, MAX_UNTRUSTED_CONFIDENCE)
      : avgConfidence;

    const parentIds = expiredWorking.map((entry) => entry.id);
    const batchHash = createHash("sha256")
      .update([...parentIds].sort().join(","))
      .digest("hex")
      .slice(0, 12);

    const summary = store.put(companionInstanceId, {
      type: "episodic",
      key: `consolidated:${now}:${batchHash}`,
      content: summaryLines.join("\n"),
      provenance: {
        source: hasUntrusted ? "external_tool" : "consolidation",
        sources,
        derivedFromCount: expiredWorking.length,
      },
      tags: ["consolidated"],
      pinned: false,
      trustedDirective: false,
      confidence: summaryConfidence,
    });

    store.linkDerivation(companionInstanceId, parentIds, summary.id);
    if (typeof store.markConsolidated === "function") {
      store.markConsolidated(companionInstanceId, parentIds, now);
    }
    createdSummaryId = summary.id;
    summarized = expiredWorking.length;
  }

  const episodicCutoff = now - maxEpisodicAgeDays * DAY_MS;
  const currentOwned = store.exportAll(companionInstanceId, {
    includeShared: false,
  });
  const countBefore = currentOwned.length;
  const expiredEpisodicIds = currentOwned
    .filter(
      (entry) =>
        entry.id !== createdSummaryId &&
        entry.type === "episodic" &&
        entry.pinned !== true &&
        entry.updatedAt < episodicCutoff,
    )
    .map((entry) => entry.id);

  for (const id of expiredEpisodicIds) {
    store.remove(companionInstanceId, id);
  }

  const removedExpired =
    expiredEpisodicIds.length === 0
      ? 0
      : countBefore -
        store.exportAll(companionInstanceId, { includeShared: false }).length;

  return { summarized, removedExpired };
}
