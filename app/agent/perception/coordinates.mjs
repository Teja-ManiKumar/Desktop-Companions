/**
 * Explicit, audited coordinate transformations across normalized model space
 * (0..1000), image pixels, logical desktop coordinates (incl. negative
 * secondary-monitor origins), physical DPI pixels, and cropped ROIs.
 */
export function norm1000BboxToImagePx(bbox, imageSize) {
  if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(n => typeof n === "number" && Number.isFinite(n))) {
    throw new TypeError("bbox must be a 4-element finite numeric array");
  }
  if (!imageSize || !(imageSize.width > 0) || !(imageSize.height > 0)) {
    throw new RangeError("imageSize must have positive width and height");
  }
  const [x1, y1, x2, y2] = bbox;
  return {
    x1: (x1 / 1000) * imageSize.width,
    y1: (y1 / 1000) * imageSize.height,
    x2: (x2 / 1000) * imageSize.width,
    y2: (y2 / 1000) * imageSize.height,
  };
}

export function imagePxToLogicalDesktop(point, { imageSize, windowBounds }) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    throw new TypeError("point must have finite x and y");
  }
  if (!imageSize || !(imageSize.width > 0) || !(imageSize.height > 0)) {
    throw new RangeError("imageSize must have positive width and height");
  }
  if (!windowBounds || !(windowBounds.width > 0) || !(windowBounds.height > 0)) {
    throw new RangeError("windowBounds must have positive width and height");
  }
  return {
    x: Math.round(windowBounds.x + (point.x / imageSize.width) * windowBounds.width),
    y: Math.round(windowBounds.y + (point.y / imageSize.height) * windowBounds.height),
  };
}

export function logicalToPhysical(point, scaleFactor = 1) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    throw new TypeError("point must have finite x and y");
  }
  if (typeof scaleFactor !== "number" || !Number.isFinite(scaleFactor) || scaleFactor <= 0) {
    throw new RangeError("scaleFactor must be a positive finite number");
  }
  return {
    x: Math.round(point.x * scaleFactor),
    y: Math.round(point.y * scaleFactor),
  };
}

export function cropPointToFullImage(point, cropOrigin) {
  return { x: point.x + cropOrigin.x, y: point.y + cropOrigin.y };
}

export function createObservationBinding({ observationId, ts, window: win, frameHash = null }) {
  return Object.freeze({
    observationId: String(observationId),
    ts: Number(ts),
    window: win
      ? Object.freeze({
          hwnd: String(win.hwnd ?? ""),
          pid: Number(win.pid ?? 0),
          bounds: win.bounds
            ? Object.freeze({
                x: Number(win.bounds.x),
                y: Number(win.bounds.y),
                width: Number(win.bounds.width),
                height: Number(win.bounds.height),
              })
            : null,
        })
      : null,
    frameHash: frameHash ? String(frameHash) : null,
  });
}

export function validateObservationBinding(binding, { now = Date.now(), maxAgeMs = 5000, window: currentWindow } = {}) {
  if (!binding || !binding.observationId) {
    return { ok: false, reason: "missing-observation-binding" };
  }
  if (!Number.isFinite(binding.ts) || !Number.isFinite(now) || !Number.isFinite(maxAgeMs) || maxAgeMs < 0) {
    return { ok: false, reason: "invalid-observation-timestamp" };
  }
  if (now - binding.ts > maxAgeMs || now < binding.ts) {
    return { ok: false, reason: "stale-observation" };
  }
  if (binding.window && currentWindow) {
    if (String(binding.window.hwnd) !== String(currentWindow.hwnd ?? "") ||
        Number(binding.window.pid) !== Number(currentWindow.pid ?? 0)) {
      return { ok: false, reason: "window-identity-changed" };
    }
    const a = binding.window.bounds;
    const b = currentWindow.bounds;
    if (Boolean(a) !== Boolean(b)) {
      return { ok: false, reason: "window-geometry-changed" };
    }
    if (a && b && (a.x !== b.x || a.y !== b.y || a.width !== b.width || a.height !== b.height)) {
      return { ok: false, reason: "window-geometry-changed" };
    }
  }
  return { ok: true };
}
