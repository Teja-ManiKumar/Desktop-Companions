import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const SAFE_SEGMENT = /^[a-zA-Z0-9._-]+$/;

function assertSafeIdentifier(value, label) {
  if (typeof value !== "string" || value.length === 0 || value.includes("..") || !SAFE_SEGMENT.test(value)) {
    throw new Error(`Invalid pack ${label}: "${String(value)}"`);
  }
}

export function verifyArchiveEntryPath(entryPath, targetRoot) {
  if (typeof entryPath !== "string" || entryPath.length === 0) {
    throw new Error("Archive entry path must be a non-empty string");
  }
  if (entryPath.includes("\0")) {
    throw new Error("Archive entry path contains null byte");
  }
  if (entryPath.startsWith("/") || entryPath.startsWith("\\") || /^[a-zA-Z]:/.test(entryPath)) {
    throw new Error(`Archive entry path must be relative: "${entryPath}"`);
  }
  const segments = entryPath.split(/[\\/]+/);
  if (segments.some(segment => segment === "..")) {
    throw new Error(`Archive entry path escapes target root: "${entryPath}"`);
  }
  const resolvedRoot = path.resolve(targetRoot);
  const resolvedEntry = path.resolve(resolvedRoot, entryPath);
  const relative = path.relative(resolvedRoot, resolvedEntry);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Archive entry path escapes target root: "${entryPath}"`);
  }
  return resolvedEntry;
}

export function verifySha256(bytesOrBuffer, expectedHex) {
  if (typeof expectedHex !== "string" || !/^[0-9a-fA-F]{64}$/.test(expectedHex)) {
    return false;
  }
  if (
    typeof bytesOrBuffer !== "string" &&
    !Buffer.isBuffer(bytesOrBuffer) &&
    !ArrayBuffer.isView(bytesOrBuffer)
  ) {
    return false;
  }
  const actual = createHash("sha256").update(bytesOrBuffer).digest();
  const expected = Buffer.from(expectedHex, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function createPackInstaller({ baseDir, verifySignature = () => false } = {}) {
  const resolvedBase = path.resolve(baseDir);

  function recoverIncompleteInstalls() {
    if (!existsSync(resolvedBase)) {
      return [];
    }
    const removed = [];
    for (const entry of readdirSync(resolvedBase, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith(".tmp-")) {
        rmSync(path.join(resolvedBase, entry.name), { recursive: true, force: true });
        removed.push(entry.name);
      }
    }
    return removed;
  }

  async function installPack({ id, version, expectedVersion, expectedSha256, bytes, entries = [], signature }) {
    assertSafeIdentifier(id, "id");
    assertSafeIdentifier(version, "version");

    if (expectedVersion !== undefined && expectedVersion !== version) {
      throw new Error(`Pack version mismatch: expected "${expectedVersion}", got "${version}"`);
    }
    if (bytes === undefined || bytes === null || !verifySha256(bytes, expectedSha256)) {
      throw new Error("Pack SHA-256 verification failed");
    }
    const signatureOk = await verifySignature({ id, version, expectedSha256, bytes, signature });
    if (!signatureOk) {
      throw new Error("Pack signature verification failed");
    }

    mkdirSync(resolvedBase, { recursive: true });
    const stageName = `.tmp-${id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const stageDir = path.join(resolvedBase, stageName);
    const packDir = path.join(resolvedBase, `${id}-${version}`);
    verifyArchiveEntryPath(`${id}-${version}`, resolvedBase);

    const validatedEntries = [];
    let hasManifest = false;

    for (const entry of entries) {
      const targetPath = verifyArchiveEntryPath(entry.path, stageDir);
      const data = entry.data ?? entry.bytes ?? entry.content ?? Buffer.alloc(0);
      const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (path.relative(stageDir, targetPath).toLowerCase() === "manifest.json") {
        hasManifest = true;
        const manifest = JSON.parse(buffer.toString("utf8"));
        if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
          throw new Error("Pack manifest.json must be a JSON object");
        }
        if (manifest.id !== id) {
          throw new Error(`Pack manifest id mismatch: expected "${id}", got "${manifest.id}"`);
        }
        if (manifest.version !== version) {
          throw new Error(`Pack manifest version mismatch: expected "${version}", got "${manifest.version}"`);
        }
      }
      validatedEntries.push({ targetPath, buffer });
    }

    mkdirSync(stageDir, { recursive: true });
    let backupDir = null;
    try {
      for (const { targetPath, buffer } of validatedEntries) {
        mkdirSync(path.dirname(targetPath), { recursive: true });
        writeFileSync(targetPath, buffer);
      }
      if (!hasManifest) {
        writeFileSync(
          path.join(stageDir, "manifest.json"),
          JSON.stringify({ id, version, sha256: expectedSha256 }, null, 2),
          "utf8",
        );
      }
      if (existsSync(packDir)) {
        backupDir = path.join(resolvedBase, `.tmp-backup-${id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
        renameSync(packDir, backupDir);
      }
      renameSync(stageDir, packDir);
      if (backupDir && existsSync(backupDir)) {
        rmSync(backupDir, { recursive: true, force: true });
      }
      return { ok: true, path: packDir };
    } catch (error) {
      if (existsSync(stageDir)) {
        rmSync(stageDir, { recursive: true, force: true });
      }
      if (backupDir && existsSync(backupDir) && !existsSync(packDir)) {
        renameSync(backupDir, packDir);
      }
      throw error;
    }
  }

  return {
    installPack,
    recoverIncompleteInstalls,
  };
}
