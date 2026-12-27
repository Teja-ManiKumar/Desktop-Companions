import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { redactSensitive } from "../safety/privacy.mjs";

export const GOAL_STATUSES = Object.freeze([
  "pending",
  "active",
  "waiting_event",
  "paused",
  "completed",
  "failed",
  "canceled",
  "uncertain",
]);

export const GOAL_KINDS = Object.freeze([
  "timer",
  "reminder",
  "event_watch",
  "task",
]);

const GOAL_KIND_SET = new Set(GOAL_KINDS);
const GOAL_STATUS_SET = new Set(GOAL_STATUSES);

const VALID_TRANSITIONS = Object.freeze({
  pending: new Set(["active", "waiting_event", "paused", "canceled"]),
  active: new Set([
    "waiting_event",
    "paused",
    "completed",
    "failed",
    "canceled",
    "uncertain",
  ]),
  waiting_event: new Set([
    "active",
    "paused",
    "completed",
    "failed",
    "canceled",
    "uncertain",
  ]),
  paused: new Set(["active", "waiting_event", "canceled"]),
  uncertain: new Set(["active", "paused", "completed", "failed", "canceled"]),
  completed: new Set(),
  failed: new Set(),
  canceled: new Set(),
});

const TERMINAL_STATUSES = new Set(["completed", "failed", "canceled"]);
const IN_FLIGHT_ALLOWED_STATUSES = new Set(["active", "waiting_event"]);

function requireInstanceId(companionInstanceId) {
  if (
    typeof companionInstanceId !== "string" ||
    companionInstanceId.trim().length === 0
  ) {
    throw new Error("ownership-denied");
  }
  return companionInstanceId;
}

function redactValue(value, active = new Set(), cache = new WeakMap()) {
  if (typeof value === "string") {
    return redactSensitive(value);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (active.has(value)) {
    return "[Circular]";
  }
  if (cache.has(value)) {
    return cache.get(value);
  }
  active.add(value);
  try {
    let out;
    if (Array.isArray(value)) {
      out = value.map((item) => redactValue(item, active, cache));
    } else {
      out = {};
      for (const [key, entry] of Object.entries(value)) {
        out[key] = redactValue(entry, active, cache);
      }
    }
    cache.set(value, out);
    return out;
  } finally {
    active.delete(value);
  }
}

function serializeJson(value, { redact = false } = {}) {
  if (value === undefined || value === null) {
    return null;
  }
  const normalized = redact ? redactValue(value) : value;
  return JSON.stringify(normalized);
}

function parseJson(raw) {
  if (raw === null || raw === undefined) {
    return null;
  }
  return JSON.parse(raw);
}

function rowToGoal(row) {
  return {
    id: row.id,
    companionInstanceId: row.companion_instance_id,
    kind: row.kind,
    title: row.title,
    status: row.status,
    trigger: parseJson(row.trigger_json),
    budget: parseJson(row.budget_json),
    checkpoint: parseJson(row.checkpoint_json),
    inFlightAction: parseJson(row.in_flight_action_json),
    requiresConfirmation: row.requires_confirmation === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function isDueGoal(goal, now, event) {
  const trigger = goal.trigger;
  if (!trigger || typeof trigger !== "object") {
    return false;
  }
  if (goal.kind === "timer" || goal.kind === "reminder") {
    return (
      typeof trigger.dueAt === "number" &&
      Number.isFinite(trigger.dueAt) &&
      trigger.dueAt <= now
    );
  }
  if (goal.kind === "event_watch") {
    if (!event || typeof event !== "object") {
      return false;
    }
    if (typeof trigger.eventType !== "string" || trigger.eventType !== event.type) {
      return false;
    }
    if (trigger.source !== undefined && trigger.source !== null) {
      return trigger.source === event.source;
    }
    return true;
  }
  return false;
}

/**
 * Standalone SQLite operational goals store with zero dependency on app/memory/.
 * Handles timers, reminders, event watches, task checkpoints, instance isolation,
 * and crash-safe restart recovery.
 */
export function createGoalStore(dbPath = ":memory:") {
  const db = new DatabaseSync(dbPath);
  let closed = false;

  if (dbPath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS goals (
      id TEXT PRIMARY KEY,
      companion_instance_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      trigger_json TEXT,
      budget_json TEXT,
      checkpoint_json TEXT,
      in_flight_action_json TEXT,
      requires_confirmation INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_goals_instance_status
      ON goals (companion_instance_id, status);
  `);

  const stmtInsert = db.prepare(`
    INSERT INTO goals (
      id,
      companion_instance_id,
      kind,
      title,
      status,
      trigger_json,
      budget_json,
      checkpoint_json,
      in_flight_action_json,
      requires_confirmation,
      created_at,
      updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const stmtGetAny = db.prepare(`SELECT * FROM goals WHERE id = ?`);
  const stmtGetOwned = db.prepare(
    `SELECT * FROM goals WHERE id = ? AND companion_instance_id = ?`,
  );
  const stmtListAll = db.prepare(
    `SELECT * FROM goals WHERE companion_instance_id = ? ORDER BY created_at ASC, rowid ASC`,
  );
  const stmtListByStatus = db.prepare(
    `SELECT * FROM goals WHERE companion_instance_id = ? AND status = ? ORDER BY created_at ASC, rowid ASC`,
  );
  const stmtListDueCandidates = db.prepare(`
    SELECT * FROM goals
    WHERE companion_instance_id = ?
      AND status IN ('pending', 'active', 'waiting_event')
      AND requires_confirmation = 0
      AND in_flight_action_json IS NULL
    ORDER BY created_at ASC, rowid ASC
  `);
  const stmtListResumable = db.prepare(`
    SELECT * FROM goals
    WHERE companion_instance_id = ?
      AND status IN ('active', 'waiting_event')
    ORDER BY created_at ASC, rowid ASC
  `);
  const stmtUpdateTransition = db.prepare(`
    UPDATE goals
    SET status = ?,
        checkpoint_json = ?,
        in_flight_action_json = ?,
        requires_confirmation = ?,
        updated_at = ?
    WHERE id = ? AND companion_instance_id = ?
  `);
  const stmtMarkInFlight = db.prepare(`
    UPDATE goals
    SET in_flight_action_json = ?,
        updated_at = ?
    WHERE id = ? AND companion_instance_id = ?
  `);
  const stmtClearInFlight = db.prepare(`
    UPDATE goals
    SET in_flight_action_json = NULL,
        checkpoint_json = ?,
        updated_at = ?
    WHERE id = ? AND companion_instance_id = ?
  `);
  const stmtMarkUncertain = db.prepare(`
    UPDATE goals
    SET status = 'uncertain',
        requires_confirmation = 1,
        updated_at = ?
    WHERE id = ? AND companion_instance_id = ?
  `);
  const stmtDelete = db.prepare(
    `DELETE FROM goals WHERE id = ? AND companion_instance_id = ?`,
  );
  const stmtSuspendAll = db.prepare(`
    UPDATE goals
    SET status = 'paused',
        updated_at = ?
    WHERE companion_instance_id = ?
      AND status IN ('active', 'waiting_event')
  `);

  function requireOwnedRow(companionInstanceId, id) {
    requireInstanceId(companionInstanceId);
    const row = stmtGetAny.get(id);
    if (!row) {
      throw new Error("goal-not-found");
    }
    if (row.companion_instance_id !== companionInstanceId) {
      throw new Error("ownership-denied");
    }
    return row;
  }

  return {
    create({
      companionInstanceId,
      kind,
      title,
      trigger = null,
      budget = null,
      checkpoint = null,
    } = {}) {
      requireInstanceId(companionInstanceId);
      if (typeof kind !== "string" || !GOAL_KIND_SET.has(kind)) {
        throw new Error(`invalid-kind: ${String(kind)}`);
      }
      const id = randomUUID();
      const now = Date.now();
      const redactedTitle =
        typeof title === "string" ? redactSensitive(title) : String(title ?? "");

      stmtInsert.run(
        id,
        companionInstanceId,
        kind,
        redactedTitle,
        "pending",
        serializeJson(trigger, { redact: true }),
        serializeJson(budget, { redact: false }),
        serializeJson(checkpoint, { redact: true }),
        null,
        0,
        now,
        now,
      );

      return rowToGoal(stmtGetOwned.get(id, companionInstanceId));
    },

    get(companionInstanceId, id) {
      requireInstanceId(companionInstanceId);
      if (typeof id !== "string" || id.length === 0) {
        return null;
      }
      const row = stmtGetOwned.get(id, companionInstanceId);
      return row ? rowToGoal(row) : null;
    },

    list(companionInstanceId, { status } = {}) {
      requireInstanceId(companionInstanceId);
      const rows =
        status !== undefined
          ? stmtListByStatus.all(companionInstanceId, status)
          : stmtListAll.all(companionInstanceId);
      return rows.map(rowToGoal);
    },

    transition(
      companionInstanceId,
      id,
      nextStatus,
      { checkpoint, inFlightAction } = {},
    ) {
      const row = requireOwnedRow(companionInstanceId, id);
      if (
        typeof nextStatus !== "string" ||
        !GOAL_STATUS_SET.has(nextStatus) ||
        !VALID_TRANSITIONS[row.status]?.has(nextStatus)
      ) {
        throw new Error("invalid-transition");
      }

      const nextCheckpointJson =
        checkpoint !== undefined
          ? serializeJson(checkpoint, { redact: true })
          : row.checkpoint_json;
      const nextInFlightJson =
        inFlightAction !== undefined
          ? serializeJson(inFlightAction, { redact: true })
          : row.in_flight_action_json;
      const nextRequiresConfirmation =
        nextStatus === "uncertain"
          ? 1
          : row.status === "uncertain"
            ? 0
            : row.requires_confirmation;
      const now = Date.now();

      stmtUpdateTransition.run(
        nextStatus,
        nextCheckpointJson,
        nextInFlightJson,
        nextRequiresConfirmation,
        now,
        id,
        companionInstanceId,
      );

      return rowToGoal(stmtGetOwned.get(id, companionInstanceId));
    },

    markInFlight(companionInstanceId, id, actionSummary) {
      const row = requireOwnedRow(companionInstanceId, id);
      if (!IN_FLIGHT_ALLOWED_STATUSES.has(row.status)) {
        throw new Error("invalid-transition");
      }
      if (actionSummary === null || actionSummary === undefined) {
        throw new TypeError("actionSummary is required");
      }
      const now = Date.now();
      stmtMarkInFlight.run(
        serializeJson(actionSummary, { redact: true }),
        now,
        id,
        companionInstanceId,
      );
      return rowToGoal(stmtGetOwned.get(id, companionInstanceId));
    },

    clearInFlight(companionInstanceId, id, checkpoint) {
      const row = requireOwnedRow(companionInstanceId, id);
      if (TERMINAL_STATUSES.has(row.status)) {
        throw new Error("invalid-transition");
      }
      const nextCheckpointJson =
        checkpoint !== undefined
          ? serializeJson(checkpoint, { redact: true })
          : row.checkpoint_json;
      const now = Date.now();
      stmtClearInFlight.run(
        nextCheckpointJson,
        now,
        id,
        companionInstanceId,
      );
      return rowToGoal(stmtGetOwned.get(id, companionInstanceId));
    },

    dueGoals(companionInstanceId, { now = Date.now(), event = null } = {}) {
      requireInstanceId(companionInstanceId);
      const rows = stmtListDueCandidates.all(companionInstanceId);
      return rows.map(rowToGoal).filter((goal) => isDueGoal(goal, now, event));
    },

    resumeAfterRestart(companionInstanceId) {
      requireInstanceId(companionInstanceId);
      const now = Date.now();
      const recovered = [];

      db.exec("BEGIN IMMEDIATE;");
      try {
        const rows = stmtListResumable.all(companionInstanceId);
        for (const row of rows) {
          if (row.in_flight_action_json !== null) {
            stmtMarkUncertain.run(now, row.id, companionInstanceId);
            recovered.push(rowToGoal(stmtGetOwned.get(row.id, companionInstanceId)));
          } else {
            recovered.push(rowToGoal(row));
          }
        }
        db.exec("COMMIT;");
      } catch (err) {
        db.exec("ROLLBACK;");
        throw err;
      }

      return recovered;
    },

    remove(companionInstanceId, id) {
      requireInstanceId(companionInstanceId);
      if (typeof id !== "string" || id.length === 0) {
        return false;
      }
      const result = stmtDelete.run(id, companionInstanceId);
      return Number(result.changes) > 0;
    },

    suspendAll(companionInstanceId) {
      requireInstanceId(companionInstanceId);
      const result = stmtSuspendAll.run(Date.now(), companionInstanceId);
      return Number(result.changes);
    },

    close() {
      if (!closed) {
        closed = true;
        db.close();
      }
    },
  };
}
