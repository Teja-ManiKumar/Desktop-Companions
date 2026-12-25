import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

const SCHEMA_VERSION = 1;

function defaultInstance() {
  return {
    preset: "classic",
    desiredCapabilities: [],
    approvedPermissions: [],
    overrides: {},
  };
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeInstance(raw) {
  if (!isPlainObject(raw)) {
    return defaultInstance();
  }
  return {
    preset: typeof raw.preset === "string" ? raw.preset : "classic",
    desiredCapabilities: Array.isArray(raw.desiredCapabilities) ? [...raw.desiredCapabilities] : [],
    approvedPermissions: Array.isArray(raw.approvedPermissions) ? [...raw.approvedPermissions] : [],
    overrides: isPlainObject(raw.overrides) ? structuredClone(raw.overrides) : {},
  };
}

function cloneInstance(instance) {
  return {
    preset: instance.preset,
    desiredCapabilities: [...instance.desiredCapabilities],
    approvedPermissions: [...instance.approvedPermissions],
    overrides: structuredClone(instance.overrides),
  };
}

export function createProfileStore(filePath) {
  let state = { version: SCHEMA_VERSION, instances: {} };

  return {
    load() {
      if (!filePath || !existsSync(filePath)) {
        state = { version: SCHEMA_VERSION, instances: {} };
        return state;
      }
      try {
        const parsed = JSON.parse(readFileSync(filePath, "utf8"));
        if (!isPlainObject(parsed) || parsed.version !== SCHEMA_VERSION || !isPlainObject(parsed.instances)) {
          state = { version: SCHEMA_VERSION, instances: {} };
          return state;
        }
        const instances = {};
        for (const [instanceId, entry] of Object.entries(parsed.instances)) {
          instances[instanceId] = normalizeInstance(entry);
        }
        state = { version: SCHEMA_VERSION, instances };
      } catch {
        state = { version: SCHEMA_VERSION, instances: {} };
      }
      return state;
    },

    save() {
      const directory = path.dirname(filePath);
      mkdirSync(directory, { recursive: true });
      const temporary = filePath + ".tmp";
      writeFileSync(temporary, JSON.stringify(state, null, 2), "utf8");
      renameSync(temporary, filePath);
    },

    getInstance(instanceId) {
      if (Object.hasOwn(state.instances, instanceId)) {
        return cloneInstance(state.instances[instanceId]);
      }
      return defaultInstance();
    },

    setInstance(instanceId, patch = {}) {
      const current = this.getInstance(instanceId);
      const next = normalizeInstance({
        ...current,
        ...patch,
        overrides: patch.overrides !== undefined ? patch.overrides : current.overrides,
      });
      state.instances[instanceId] = next;
      return cloneInstance(next);
    },

    deleteInstance(instanceId) {
      if (!Object.hasOwn(state.instances, instanceId)) {
        return false;
      }
      delete state.instances[instanceId];
      return true;
    },
  };
}
