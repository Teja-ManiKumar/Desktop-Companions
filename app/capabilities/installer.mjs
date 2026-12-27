import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const SAFE_SEGMENT = /^[a-zA-Z0-9._-]+$/;
const PACK_FORMAT = "dc-pack-v1";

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
  const WINDOWS_RESERVED = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;
  for (const segment of segments) {
    if (segment === "..") {
      throw new Error(`Archive entry path escapes target root: "${entryPath}"`);
    }
    // Security #8: reject Windows trailing dots/spaces, ADS colons, and reserved device names.
    if (segment.includes(":") || (segment !== "." && /[. ]$/.test(segment)) || WINDOWS_RESERVED.test(segment)) {
      throw new Error(`Archive entry path contains unsafe segment: "${entryPath}"`);
    }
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

/**
 * Encodes a self-contained `dc-pack-v1` archive buffer whose extracted entries
 * are bound directly to the hashed and signed archive bytes.
 */
export function encodePackBundle({ id, version, files = [], meta = {} }) {
  assertSafeIdentifier(id, "id");
  assertSafeIdentifier(version, "version");
  const encodedFiles = files.map(file => {
    const raw = file.data ?? file.bytes ?? file.content ?? Buffer.alloc(0);
    const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    return {
      path: file.path,
      dataBase64: buffer.toString("base64"),
      sha256: createHash("sha256").update(buffer).digest("hex"),
    };
  });
  return Buffer.from(
    JSON.stringify({
      format: PACK_FORMAT,
      manifest: { ...meta, id, version },
      files: encodedFiles,
    }),
    "utf8",
  );
}

/**
 * Extracts entries strictly from already-verified `dc-pack-v1` archive bytes.
 */
export function decodePackBundle(verifiedBytes) {
  let bundle;
  try {
    bundle = JSON.parse(verifiedBytes.toString("utf8"));
  } catch {
    throw new Error("Pack archive bytes are not a valid dc-pack-v1 bundle");
  }
  if (bundle === null || typeof bundle !== "object" || Array.isArray(bundle)) {
    throw new Error("Pack archive bundle must be an object");
  }
  if (bundle.format !== PACK_FORMAT) {
    throw new Error(`Unsupported pack archive format: "${String(bundle.format)}"`);
  }
  if (bundle.manifest === null || typeof bundle.manifest !== "object" || Array.isArray(bundle.manifest)) {
    throw new Error("Pack bundle manifest must be an object");
  }
  if (!Array.isArray(bundle.files)) {
    throw new Error("Pack bundle files must be an array");
  }
  const entries = [];
  for (const file of bundle.files) {
    if (file === null || typeof file !== "object" || typeof file.path !== "string" || typeof file.dataBase64 !== "string") {
      throw new Error("Pack bundle file entry is invalid");
    }
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(file.dataBase64) || file.dataBase64.length % 4 !== 0) {
      throw new Error(`Pack entry has invalid base64 payload: "${file.path}"`);
    }
    const data = Buffer.from(file.dataBase64, "base64");
    if (file.sha256 !== undefined && !verifySha256(data, file.sha256)) {
      throw new Error(`Pack entry SHA-256 verification failed: "${file.path}"`);
    }
    entries.push({ path: file.path, data });
  }
  return { manifest: bundle.manifest, entries };
}

function toImmutableBuffer(input) {
  if (typeof input === "string") {
    return Buffer.from(input, "utf8");
  }
  if (Buffer.isBuffer(input)) {
    return Buffer.from(input);
  }
  if (ArrayBuffer.isView(input)) {
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength).subarray();
  }
  return null;
}

export function createPackInstaller({
  baseDir,
  verifySignature = () => false,
  extractEntries = decodePackBundle,
} = {}) {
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

  async function installPack(request) {
    const { id, version, expectedVersion, expectedSha256, bytes, signature } = request ?? {};
    assertSafeIdentifier(id, "id");
    assertSafeIdentifier(version, "version");

    if (request && Object.hasOwn(request, "entries") && request.entries !== undefined) {
      throw new Error("Pack entries must be derived from verified archive bytes, not supplied separately");
    }
    if (expectedVersion !== undefined && expectedVersion !== version) {
      throw new Error(`Pack version mismatch: expected "${expectedVersion}", got "${version}"`);
    }
    // Snapshot bytes once before hashing, signature verification, and extraction to prevent TOCTOU mutation.
    const rawCopy = toImmutableBuffer(bytes);
    if (rawCopy === null) {
      throw new Error("Pack SHA-256 verification failed");
    }
    const verifiedBytes = Buffer.allocUnsafe(rawCopy.length);
    rawCopy.copy(verifiedBytes);

    if (!verifySha256(verifiedBytes, expectedSha256)) {
      throw new Error("Pack SHA-256 verification failed");
    }
    const signatureOk = await verifySignature({ id, version, expectedSha256, bytes: Buffer.from(verifiedBytes), signature });
    if (!signatureOk) {
      throw new Error("Pack signature verification failed");
    }

    const extracted = await extractEntries(verifiedBytes);
    const extractedEntries = Array.isArray(extracted) ? extracted : extracted?.entries;
    const bundleManifest = Array.isArray(extracted) ? undefined : extracted?.manifest;
    if (!Array.isArray(extractedEntries)) {
      throw new Error("Archive extractor must return entries derived from verified bytes");
    }
    if (bundleManifest !== undefined) {
      if (bundleManifest === null || typeof bundleManifest !== "object" || Array.isArray(bundleManifest)) {
        throw new Error("Pack manifest.json must be a JSON object");
      }
      if (bundleManifest.id !== id) {
        throw new Error(`Pack manifest id mismatch: expected "${id}", got "${bundleManifest.id}"`);
      }
      if (bundleManifest.version !== version) {
        throw new Error(`Pack manifest version mismatch: expected "${version}", got "${bundleManifest.version}"`);
      }
    }

    mkdirSync(resolvedBase, { recursive: true });
    const stageName = `.tmp-${id}-${randomUUID()}`;
    const stageDir = path.join(resolvedBase, stageName);
    const packDir = path.join(resolvedBase, `${id}-${version}`);
    verifyArchiveEntryPath(`${id}-${version}`, resolvedBase);

    const validatedEntries = [];
    let hasManifest = false;

    for (const entry of extractedEntries) {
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
        backupDir = path.join(resolvedBase, `.tmp-backup-${id}-${randomUUID()}`);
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
