/**
 * Coordinates single-Esc (annotation clear), double-Esc / emergency stop
 * (abort all active work), and actual OS input-stop latency recording.
 *
 * Stop latency is never synthesized at abort-emission time; it remains `null`
 * until `recordExecutionStopped()` is called once the OS input layer stops.
 */
export function createCancellation({
  doubleEscWindowMs = 600,
  clock = () => performance.now(),
} = {}) {
  let controller = new AbortController();
  let lastEscAt = null;
  let cancelRequestedAt = null;
  let cancelReason = null;
  let stoppedLatencyMs = null;

  function abortAll(reason, ts) {
    if (!controller.signal.aborted) {
      cancelRequestedAt = ts;
      cancelReason = reason;
      lastEscAt = null;
      controller.abort(reason);
    }
    return { scope: "all", reason: cancelReason };
  }

  function handleEscape(ts = clock()) {
    if (controller.signal.aborted) {
      return { scope: "all", reason: cancelReason };
    }
    if (lastEscAt !== null && ts >= lastEscAt && ts - lastEscAt <= doubleEscWindowMs) {
      return abortAll("double-escape", ts);
    }
    lastEscAt = ts;
    return { scope: "annotations" };
  }

  function triggerEmergency(reason = "emergency-stop", ts = clock()) {
    return abortAll(reason, ts);
  }

  function recordExecutionStopped(ts = clock()) {
    if (cancelRequestedAt === null || typeof ts !== "number" || !Number.isFinite(ts)) {
      return null;
    }
    if (stoppedLatencyMs === null) {
      stoppedLatencyMs = Math.max(0, ts - cancelRequestedAt);
    }
    return stoppedLatencyMs;
  }

  function reset() {
    controller = new AbortController();
    lastEscAt = null;
    cancelRequestedAt = null;
    cancelReason = null;
    stoppedLatencyMs = null;
  }

  function lastAbortLatencyMs() {
    return stoppedLatencyMs;
  }

  function isCancelled() {
    return controller.signal.aborted;
  }

  return {
    get signal() {
      return controller.signal;
    },
    handleEscape,
    triggerEmergency,
    recordExecutionStopped,
    reset,
    lastAbortLatencyMs,
    isCancelled,
  };
}
