import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { computeDecayedConfidence } from "./consolidation.mjs";
import {
  MEMORY_TYPES,
  isUntrustedSource,
  sanitizeMemoryInput,
  validateRoutine,
} from "./schemas.mjs";

export const CURRENT_SCHEMA_VERSION = 1;

const SHARED_OWNER = "shared";
const DAY_MS = 86_400_000;
const MAX_UNTRUSTED_CONFIDENCE = 0.4;
const MEMORY_TYPE_SET = new Set(MEMORY_TYPES);

function enforceStickyTaint(
  existingProvenance,
  existingTrustedDirective,
  existingConfidence,
  sanitized,
) {
  if (isUntrustedSource(existingProvenance?.source)) {
    return {
      ...sanitized,
      provenance: {
        ...sanitized.provenance,
        source: existingProvenance.source,
      },
      confidence: Math.min(
        sanitized.confidence,
        existingConfidence,
        MAX_UNTRUSTED_CONFIDENCE,
      ),
      pinned: false,
      trustedDirective: false,
    };
  }
  if (!existingTrustedDirective && sanitized.trustedDirective) {
    return {
      ...sanitized,
      trustedDirective: false,
    };
  }
  return sanitized;
}

function requireCallerId(callerInstanceId) {
  if (
    typeof callerInstanceId !== "string" ||
    callerInstanceId.trim().length === 0 ||
    callerInstanceId.trim() === SHARED_OWNER
  ) {
    throw new Error("ownership-denied");
  }
  return callerInstanceId.trim();
}

function computeByteSize(key, content, provenanceJson, tagsJson) {
  return (
    Buffer.byteLength(key, "utf8") +
    Buffer.byteLength(content, "utf8") +
    Buffer.byteLength(provenanceJson, "utf8") +
    Buffer.byteLength(tagsJson, "utf8")
  );
}

function tokenize(text) {
  if (typeof text !== "string" || text.trim().length === 0) {
    return [];
  }
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length > 0);
}

function rowToMemory(row) {
  return {
    id: row.id,
    ownerId: row.owner_id,
    type: row.type,
    key: row.key,
    content: row.content,
    provenance: JSON.parse(row.provenance_json),
    tags: JSON.parse(row.tags_json),
    confidence: row.confidence,
    pinned: row.pinned === 1,
    trustedDirective: row.trusted_directive === 1,
    status: row.status,
    supersededBy: row.superseded_by,
    expiresAt: row.expires_at,
    consolidatedAt: row.consolidated_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function openAndVerifyDb(dbPath) {
  let db;
  try {
    db = new DatabaseSync(dbPath);
    if (dbPath !== ":memory:") {
      const checks = db.prepare("PRAGMA integrity_check").all();
      const ok =
        checks.length === 1 &&
        String(checks[0]?.integrity_check ?? "").toLowerCase() === "ok";
      if (!ok) {
        db.close();
        throw new Error("memory-db-corrupt");
      }
      db.exec("PRAGMA journal_mode = WAL;");
    }
    return db;
  } catch (err) {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close error while surfacing corruption.
      }
    }
    if (err instanceof Error && err.message === "memory-db-corrupt") {
      throw err;
    }
    throw new Error("memory-db-corrupt", { cause: err });
  }
}

function runMigrations(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  const row = db
    .prepare("SELECT value FROM meta WHERE key = 'schema_version'")
    .get();
  const currentVersion = row ? Number.parseInt(row.value, 10) : 0;

  if (!Number.isInteger(currentVersion) || currentVersion < 0) {
    throw new Error("memory-db-corrupt");
  }
  if (currentVersion > CURRENT_SCHEMA_VERSION) {
    throw new Error("unsupported-schema-version");
  }
  if (currentVersion === CURRENT_SCHEMA_VERSION) {
    const cols = db.prepare("PRAGMA table_info(memories)").all();
    if (!cols.some((col) => col.name === "consolidated_at")) {
      db.exec("ALTER TABLE memories ADD COLUMN consolidated_at INTEGER;");
    }
    return;
  }

  db.exec("BEGIN IMMEDIATE;");
  try {
    if (currentVersion < 1) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS memories (
          id TEXT PRIMARY KEY,
          owner_id TEXT NOT NULL,
          type TEXT NOT NULL,
          key TEXT NOT NULL,
          content TEXT NOT NULL,
          provenance_json TEXT NOT NULL,
          tags_json TEXT NOT NULL,
          confidence REAL NOT NULL,
          pinned INTEGER NOT NULL DEFAULT 0,
          trusted_directive INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'active',
          superseded_by TEXT,
          expires_at INTEGER,
          consolidated_at INTEGER,
          byte_size INTEGER NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_memories_owner_type_key
          ON memories (owner_id, type, key, status);
        CREATE INDEX IF NOT EXISTS idx_memories_owner_type_status
          ON memories (owner_id, type, status);
        CREATE INDEX IF NOT EXISTS idx_memories_owner_status_updated
          ON memories (owner_id, status, updated_at);

        CREATE TABLE IF NOT EXISTS memory_derivations (
          parent_id TEXT NOT NULL,
          derived_id TEXT NOT NULL,
          owner_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (parent_id, derived_id)
        );
        CREATE INDEX IF NOT EXISTS idx_derivations_parent
          ON memory_derivations (parent_id);
        CREATE INDEX IF NOT EXISTS idx_derivations_derived
          ON memory_derivations (derived_id);
      `);
    }

    db.prepare(
      `INSERT INTO meta (key, value) VALUES ('schema_version', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(String(CURRENT_SCHEMA_VERSION));

    db.exec("COMMIT;");
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
}

/**
 * Hardened 8-type SQLite memory store with strict companionInstanceId ownership,
 * provenance/poisoning guards, contradiction superseding, ranked retrieval with
 * confidence decay, storage caps, and transitive deletion propagation.
 */
export function createMemoryStore(
  dbPath = ":memory:",
  {
    maxEntriesPerInstance = 5000,
    maxBytesPerInstance = 10 * 1024 * 1024,
    clock = () => Date.now(),
  } = {},
) {
  const db = openAndVerifyDb(dbPath);
  let closed = false;

  try {
    runMigrations(db);
  } catch (err) {
    db.close();
    throw err;
  }

  const stmtInsert = db.prepare(`
    INSERT INTO memories (
      id,
      owner_id,
      type,
      key,
      content,
      provenance_json,
      tags_json,
      confidence,
      pinned,
      trusted_directive,
      status,
      superseded_by,
      expires_at,
      byte_size,
      created_at,
      updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?, ?, ?)
  `);

  const stmtGetAny = db.prepare(`SELECT * FROM memories WHERE id = ?`);
  const stmtGetReadable = db.prepare(
    `SELECT * FROM memories WHERE id = ? AND (owner_id = ? OR owner_id = 'shared')`,
  );
  const stmtFindActiveByKey = db.prepare(`
    SELECT * FROM memories
    WHERE owner_id = ? AND type = ? AND key = ? AND status = 'active'
    ORDER BY updated_at DESC, rowid DESC
  `);
  const stmtSupersede = db.prepare(`
    UPDATE memories
    SET status = 'superseded',
        superseded_by = ?,
        updated_at = ?
    WHERE id = ? AND owner_id = ?
  `);
  const stmtUpdate = db.prepare(`
    UPDATE memories
    SET key = ?,
        content = ?,
        provenance_json = ?,
        tags_json = ?,
        confidence = ?,
        pinned = ?,
        trusted_directive = ?,
        expires_at = ?,
        byte_size = ?,
        updated_at = ?
    WHERE id = ? AND owner_id = ?
  `);
  const stmtUsage = db.prepare(`
    SELECT COUNT(*) AS count, COALESCE(SUM(byte_size), 0) AS bytes
    FROM memories
    WHERE owner_id = ?
  `);
  const stmtPrunableCandidates = db.prepare(`
    SELECT id FROM memories
    WHERE owner_id = ?
      AND pinned = 0
      AND type IN ('working', 'episodic')
      AND id != ?
    ORDER BY
      CASE WHEN type = 'working' THEN 0 ELSE 1 END ASC,
      updated_at ASC,
      created_at ASC,
      rowid ASC
  `);
  const stmtMarkConsolidated = db.prepare(`
    UPDATE memories
    SET consolidated_at = ?
    WHERE id = ? AND owner_id = ? AND consolidated_at IS NULL
  `);
  const stmtDeleteOwned = db.prepare(
    `DELETE FROM memories WHERE id = ? AND owner_id = ?`,
  );
  const stmtSelectDerived = db.prepare(
    `SELECT derived_id FROM memory_derivations WHERE parent_id = ? AND owner_id = ?`,
  );
  const stmtSelectParents = db.prepare(
    `SELECT parent_id FROM memory_derivations WHERE derived_id = ? AND owner_id = ?`,
  );
  const stmtDeleteDerivationsFor = db.prepare(`
    DELETE FROM memory_derivations
    WHERE owner_id = ? AND (parent_id = ? OR derived_id = ?)
  `);
  const stmtInsertDerivation = db.prepare(`
    INSERT OR IGNORE INTO memory_derivations (parent_id, derived_id, owner_id, created_at)
    VALUES (?, ?, ?, ?)
  `);
  const stmtListOwned = db.prepare(
    `SELECT * FROM memories WHERE owner_id = ? ORDER BY created_at ASC, rowid ASC`,
  );
  const stmtListOwnedAndShared = db.prepare(`
    SELECT * FROM memories
    WHERE owner_id = ? OR owner_id = 'shared'
    ORDER BY created_at ASC, rowid ASC
  `);
  const stmtIdsByOwnerAndType = db.prepare(
    `SELECT id FROM memories WHERE owner_id = ? AND type = ?`,
  );

  function deleteWithPropagation(ownerId, seedIds) {
    const visited = new Set();
    const queue = [];
    for (const id of seedIds) {
      if (!visited.has(id)) {
        visited.add(id);
        queue.push(id);
      }
    }

    let removed = 0;
    while (queue.length > 0) {
      const currentId = queue.shift();
      const children = stmtSelectDerived.all(currentId, ownerId);
      for (const child of children) {
        if (!visited.has(child.derived_id)) {
          visited.add(child.derived_id);
          queue.push(child.derived_id);
        }
      }
      stmtDeleteDerivationsFor.run(ownerId, currentId, currentId);
      const res = stmtDeleteOwned.run(currentId, ownerId);
      removed += Number(res.changes);
    }
    return removed;
  }

  function subtreeHasProtectedNode(ownerId, rootId, excludeId) {
    const visited = new Set([rootId]);
    const queue = [rootId];
    while (queue.length > 0) {
      const currentId = queue.shift();
      if (currentId === excludeId) {
        return true;
      }
      const row = stmtGetAny.get(currentId);
      if (row && (row.pinned === 1 || row.type === "identity")) {
        return true;
      }
      const children = stmtSelectDerived.all(currentId, ownerId);
      for (const child of children) {
        if (!visited.has(child.derived_id)) {
          visited.add(child.derived_id);
          queue.push(child.derived_id);
        }
      }
    }
    return false;
  }

  function ensureCapacity(ownerId, addedEntries, addedBytes, excludeId = "") {
    for (;;) {
      const usage = stmtUsage.get(ownerId);
      const count = Number(usage.count);
      const bytes = Number(usage.bytes);
      if (
        count + addedEntries <= maxEntriesPerInstance &&
        bytes + addedBytes <= maxBytesPerInstance
      ) {
        return;
      }
      const candidates = stmtPrunableCandidates.all(ownerId, excludeId);
      let victimId = null;
      for (const candidate of candidates) {
        if (!subtreeHasProtectedNode(ownerId, candidate.id, excludeId)) {
          victimId = candidate.id;
          break;
        }
      }
      if (!victimId) {
        throw new Error("storage-cap-exceeded");
      }
      deleteWithPropagation(ownerId, [victimId]);
    }
  }

  function runInTransaction(fn) {
    db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      db.exec("COMMIT;");
      return result;
    } catch (err) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback failure if SQLite already aborted the transaction.
      }
      throw err;
    }
  }

  function put(callerInstanceId, entry) {
    const callerId = requireCallerId(callerInstanceId);
    const ownerId =
      entry?.scope === SHARED_OWNER ? SHARED_OWNER : callerId;

    if (
      entry?.companionInstanceId !== undefined &&
      entry.companionInstanceId !== ownerId
    ) {
      throw new Error("ownership-denied");
    }

    const sanitizedInput = sanitizeMemoryInput({
      ...entry,
      companionInstanceId: ownerId,
    });
    const now = clock();

    return runInTransaction(() => {
      const activeMatches = stmtFindActiveByKey.all(
        ownerId,
        sanitizedInput.type,
        sanitizedInput.key,
      );

      if (
        activeMatches.length > 0 &&
        activeMatches[0].content === sanitizedInput.content
      ) {
        const existing = activeMatches[0];
        const existingProvenance = JSON.parse(existing.provenance_json);
        const sanitized = enforceStickyTaint(
          existingProvenance,
          existing.trusted_directive === 1,
          existing.confidence,
          sanitizedInput,
        );
        const provenanceJson = JSON.stringify(sanitized.provenance);
        const tagsJson = JSON.stringify(sanitized.tags);
        const byteSize = computeByteSize(
          sanitized.key,
          sanitized.content,
          provenanceJson,
          tagsJson,
        );
        const byteDelta = byteSize - existing.byte_size;
        if (byteDelta > 0) {
          ensureCapacity(ownerId, 0, byteDelta, existing.id);
        }
        stmtUpdate.run(
          sanitized.key,
          sanitized.content,
          provenanceJson,
          tagsJson,
          sanitized.confidence,
          sanitized.pinned ? 1 : 0,
          sanitized.trustedDirective ? 1 : 0,
          sanitized.expiresAt,
          byteSize,
          now,
          existing.id,
          ownerId,
        );
        return rowToMemory(stmtGetAny.get(existing.id));
      }

      const provenanceJson = JSON.stringify(sanitizedInput.provenance);
      const tagsJson = JSON.stringify(sanitizedInput.tags);
      const byteSize = computeByteSize(
        sanitizedInput.key,
        sanitizedInput.content,
        provenanceJson,
        tagsJson,
      );

      ensureCapacity(ownerId, 1, byteSize);

      const newId = randomUUID();
      stmtInsert.run(
        newId,
        ownerId,
        sanitizedInput.type,
        sanitizedInput.key,
        sanitizedInput.content,
        provenanceJson,
        tagsJson,
        sanitizedInput.confidence,
        sanitizedInput.pinned ? 1 : 0,
        sanitizedInput.trustedDirective ? 1 : 0,
        sanitizedInput.expiresAt,
        byteSize,
        now,
        now,
      );

      for (const old of activeMatches) {
        stmtSupersede.run(newId, now, old.id, ownerId);
      }

      return rowToMemory(stmtGetAny.get(newId));
    });
  }

  return {
    put,

    get(callerInstanceId, id) {
      const callerId = requireCallerId(callerInstanceId);
      if (typeof id !== "string" || id.length === 0) {
        return null;
      }
      const row = stmtGetReadable.get(id, callerId);
      return row ? rowToMemory(row) : null;
    },

    query(
      callerInstanceId,
      {
        type,
        text,
        includeShared = true,
        includeSuperseded = false,
        limit = 20,
      } = {},
    ) {
      const callerId = requireCallerId(callerInstanceId);
      const clauses = [];
      const params = [];

      if (includeShared) {
        clauses.push("(owner_id = ? OR owner_id = 'shared')");
        params.push(callerId);
      } else {
        clauses.push("owner_id = ?");
        params.push(callerId);
      }

      if (type !== undefined) {
        if (typeof type !== "string" || !MEMORY_TYPE_SET.has(type)) {
          throw new TypeError(`Invalid memory type: ${String(type)}`);
        }
        clauses.push("type = ?");
        params.push(type);
      }

      if (!includeSuperseded) {
        clauses.push("status = 'active'");
      }

      const sql = `SELECT * FROM memories WHERE ${clauses.join(" AND ")}`;
      const rows = db.prepare(sql).all(...params);

      const now = clock();
      const queryTokens = tokenize(text);
      const lowerQuery =
        typeof text === "string" ? text.trim().toLowerCase() : "";

      const scored = [];
      for (const row of rows) {
        const memory = rowToMemory(row);
        const haystack = `${memory.key} ${memory.content} ${memory.tags.join(" ")}`.toLowerCase();

        let overlapScore = 0;
        let exactBonus = 0;
        if (queryTokens.length > 0) {
          const docTokenSet = new Set(tokenize(haystack));
          let hits = 0;
          for (const token of queryTokens) {
            if (docTokenSet.has(token)) {
              hits += 1;
            }
          }
          if (hits === 0 && !haystack.includes(lowerQuery)) {
            continue;
          }
          overlapScore = hits / queryTokens.length;
          if (lowerQuery.length > 0 && haystack.includes(lowerQuery)) {
            exactBonus = 0.3;
          }
        }

        const decayedConfidence = computeDecayedConfidence({
          confidence: memory.confidence,
          updatedAt: memory.updatedAt,
          now,
          pinned: memory.pinned,
        });
        const ageDays = Math.max(0, (now - memory.updatedAt) / DAY_MS);
        const recencyScore = Math.pow(0.5, ageDays / 30);
        const pinnedBoost = memory.pinned ? 0.5 : 0;

        const score =
          (queryTokens.length > 0 ? overlapScore * 2.0 + exactBonus : 0) +
          decayedConfidence * 1.0 +
          recencyScore * 0.5 +
          pinnedBoost;

        scored.push({
          memory: {
            ...memory,
            decayedConfidence,
            score,
          },
          score,
          updatedAt: memory.updatedAt,
          createdAt: memory.createdAt,
          id: memory.id,
        });
      }

      scored.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
        if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
        return a.id.localeCompare(b.id);
      });

      const cappedLimit =
        typeof limit === "number" && Number.isFinite(limit)
          ? Math.max(0, Math.floor(limit))
          : 20;
      return scored.slice(0, cappedLimit).map((item) => item.memory);
    },

    update(callerInstanceId, id, patch = {}) {
      const callerId = requireCallerId(callerInstanceId);
      const row = stmtGetAny.get(id);
      if (!row) {
        throw new Error("memory-not-found");
      }
      if (row.owner_id === SHARED_OWNER) {
        if (patch?.allowSharedEdit !== true) {
          throw new Error("ownership-denied");
        }
      } else if (row.owner_id !== callerId) {
        throw new Error("ownership-denied");
      }

      const existing = rowToMemory(row);
      const sanitizedInput = sanitizeMemoryInput({
        companionInstanceId: row.owner_id,
        type: existing.type,
        key: patch.key !== undefined ? patch.key : existing.key,
        content: patch.content !== undefined ? patch.content : existing.content,
        provenance:
          patch.provenance !== undefined
            ? patch.provenance
            : existing.provenance,
        tags: patch.tags !== undefined ? patch.tags : existing.tags,
        pinned: patch.pinned !== undefined ? patch.pinned : existing.pinned,
        expiresAt:
          patch.expiresAt !== undefined ? patch.expiresAt : existing.expiresAt,
        confidence:
          patch.confidence !== undefined
            ? patch.confidence
            : existing.confidence,
        trustedDirective:
          patch.trustedDirective !== undefined
            ? patch.trustedDirective
            : existing.trustedDirective,
      });
      const sanitized = enforceStickyTaint(
        existing.provenance,
        existing.trustedDirective,
        existing.confidence,
        sanitizedInput,
      );

      const provenanceJson = JSON.stringify(sanitized.provenance);
      const tagsJson = JSON.stringify(sanitized.tags);
      const byteSize = computeByteSize(
        sanitized.key,
        sanitized.content,
        provenanceJson,
        tagsJson,
      );
      const now = clock();

      return runInTransaction(() => {
        const byteDelta = byteSize - row.byte_size;
        if (byteDelta > 0) {
          ensureCapacity(row.owner_id, 0, byteDelta, row.id);
        }
        stmtUpdate.run(
          sanitized.key,
          sanitized.content,
          provenanceJson,
          tagsJson,
          sanitized.confidence,
          sanitized.pinned ? 1 : 0,
          sanitized.trustedDirective ? 1 : 0,
          sanitized.expiresAt,
          byteSize,
          now,
          row.id,
          row.owner_id,
        );
        return rowToMemory(stmtGetAny.get(row.id));
      });
    },

    remove(callerInstanceId, id) {
      const callerId = requireCallerId(callerInstanceId);
      if (typeof id !== "string" || id.length === 0) {
        return false;
      }
      const row = stmtGetAny.get(id);
      if (!row) {
        return false;
      }
      if (row.owner_id !== callerId) {
        throw new Error("ownership-denied");
      }
      return runInTransaction(() => {
        const removed = deleteWithPropagation(callerId, [id]);
        return removed > 0;
      });
    },

    linkDerivation(callerInstanceId, parentIds, derivedId) {
      const callerId = requireCallerId(callerInstanceId);
      if (!Array.isArray(parentIds) || parentIds.length === 0) {
        throw new TypeError("linkDerivation: non-empty parentIds array required");
      }
      if (typeof derivedId !== "string" || derivedId.trim().length === 0) {
        throw new TypeError("linkDerivation: valid derivedId required");
      }

      const derivedRow = stmtGetAny.get(derivedId);
      if (!derivedRow) {
        throw new Error("memory-not-found");
      }
      if (derivedRow.owner_id !== callerId) {
        throw new Error("ownership-denied");
      }

      for (const parentId of parentIds) {
        if (typeof parentId !== "string" || parentId.trim().length === 0) {
          throw new TypeError("linkDerivation: valid parentId required");
        }
        const parentRow = stmtGetAny.get(parentId);
        if (!parentRow) {
          throw new Error("memory-not-found");
        }
        if (parentRow.owner_id !== callerId) {
          throw new Error("ownership-denied");
        }
      }

      const now = clock();
      runInTransaction(() => {
        for (const parentId of parentIds) {
          stmtInsertDerivation.run(parentId, derivedId, callerId, now);
        }
      });
    },

    getDerivations(callerInstanceId, id) {
      const callerId = requireCallerId(callerInstanceId);
      const row = stmtGetAny.get(id);
      if (!row) {
        return null;
      }
      if (row.owner_id !== callerId) {
        throw new Error("ownership-denied");
      }
      return {
        parentIds: stmtSelectParents
          .all(id, callerId)
          .map((r) => r.parent_id),
        derivedIds: stmtSelectDerived
          .all(id, callerId)
          .map((r) => r.derived_id),
      };
    },

    markConsolidated(callerInstanceId, ids, timestamp = clock()) {
      const callerId = requireCallerId(callerInstanceId);
      if (!Array.isArray(ids) || ids.length === 0) {
        return 0;
      }
      return runInTransaction(() => {
        let updated = 0;
        for (const id of ids) {
          if (typeof id !== "string" || id.trim().length === 0) {
            continue;
          }
          const row = stmtGetAny.get(id);
          if (!row) {
            continue;
          }
          if (row.owner_id !== callerId) {
            throw new Error("ownership-denied");
          }
          const res = stmtMarkConsolidated.run(timestamp, id, callerId);
          updated += Number(res.changes);
        }
        return updated;
      });
    },

    exportAll(callerInstanceId, { includeShared = false } = {}) {
      const callerId = requireCallerId(callerInstanceId);
      const rows = includeShared
        ? stmtListOwnedAndShared.all(callerId)
        : stmtListOwned.all(callerId);
      return rows.map(rowToMemory);
    },

    deleteAllByType(callerInstanceId, type) {
      const callerId = requireCallerId(callerInstanceId);
      if (typeof type !== "string" || !MEMORY_TYPE_SET.has(type)) {
        throw new TypeError(`Invalid memory type: ${String(type)}`);
      }
      return runInTransaction(() => {
        const seedIds = stmtIdsByOwnerAndType
          .all(callerId, type)
          .map((row) => row.id);
        if (seedIds.length === 0) {
          return 0;
        }
        return deleteWithPropagation(callerId, seedIds);
      });
    },

    saveRoutine(callerInstanceId, routine) {
      const callerId = requireCallerId(callerInstanceId);
      const normalized = validateRoutine(routine);
      return put(callerId, {
        type: "procedural",
        key: `routine:${normalized.appName.toLowerCase()}:${normalized.name.toLowerCase()}`,
        content: JSON.stringify(normalized),
        provenance: routine?.provenance ?? { source: "user" },
        tags: ["routine", normalized.appName.toLowerCase()],
        pinned: routine?.pinned ?? false,
        confidence: routine?.confidence,
        trustedDirective: routine?.trustedDirective,
      });
    },

    close() {
      if (!closed) {
        closed = true;
        db.close();
      }
    },
  };
}
