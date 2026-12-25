function extractLocalHour(now) {
  if (now instanceof Date && Number.isFinite(now.getTime())) {
    return now.getHours() + now.getMinutes() / 60;
  }
  if (typeof now === "number" && Number.isFinite(now)) {
    const d = new Date(now);
    return d.getHours() + d.getMinutes() / 60;
  }
  return null;
}

export function isInQuietHours(now, quietHours) {
  if (!quietHours || typeof quietHours !== "object") return false;
  const { startHour, endHour } = quietHours;
  if (
    typeof startHour !== "number" ||
    !Number.isFinite(startHour) ||
    typeof endHour !== "number" ||
    !Number.isFinite(endHour)
  ) {
    return false;
  }

  const start = ((startHour % 24) + 24) % 24;
  const end = ((endHour % 24) + 24) % 24;
  if (start === end) return false;

  const hour = extractLocalHour(now);
  if (hour === null) return false;

  if (start < end) {
    return hour >= start && hour < end;
  }
  return hour >= start || hour < end;
}

export function shouldInitiate(
  candidate,
  {
    now = Date.now(),
    lastInitiatedAt = -Infinity,
    quietHours = null,
    userTyping = false,
    cooldownMs = 10 * 60_000,
    threshold = 0.65,
    permissionGranted = true,
  } = {},
) {
  if (!permissionGranted) {
    return { initiate: false, suppressedBy: "permission-denied" };
  }

  if (isInQuietHours(now, quietHours)) {
    return { initiate: false, suppressedBy: "quiet-hours" };
  }

  if (userTyping === true) {
    return { initiate: false, suppressedBy: "user-typing" };
  }

  const safeCooldown =
    typeof cooldownMs === "number" && Number.isFinite(cooldownMs) && cooldownMs >= 0
      ? cooldownMs
      : 10 * 60_000;

  const nowMs = now instanceof Date ? now.getTime() : now;
  const lastInitiatedMs =
    lastInitiatedAt instanceof Date ? lastInitiatedAt.getTime() : lastInitiatedAt;

  if (
    typeof lastInitiatedMs === "number" &&
    Number.isFinite(lastInitiatedMs) &&
    typeof nowMs === "number" &&
    Number.isFinite(nowMs) &&
    nowMs - lastInitiatedMs < safeCooldown
  ) {
    return { initiate: false, suppressedBy: "cooldown" };
  }

  const salience =
    typeof candidate?.salience === "number" && Number.isFinite(candidate.salience)
      ? candidate.salience
      : 0;
  const safeThreshold =
    typeof threshold === "number" && Number.isFinite(threshold) ? threshold : 0.65;

  if (salience < safeThreshold) {
    return { initiate: false, suppressedBy: "below-threshold" };
  }

  return { initiate: true };
}
