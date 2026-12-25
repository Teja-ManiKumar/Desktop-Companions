function assertPct(name, value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) {
    throw new RangeError(`${name} must be a finite number between 0 and 100`);
  }
}

export function createResourceGuard({
  suspendRamPct = 82,
  resumeRamPct = 72,
  lowBatteryPct = 20,
  resumeBatteryPct = 25,
  highCpuPct = 90,
} = {}) {
  assertPct("suspendRamPct", suspendRamPct);
  assertPct("resumeRamPct", resumeRamPct);
  assertPct("lowBatteryPct", lowBatteryPct);
  assertPct("resumeBatteryPct", resumeBatteryPct);
  assertPct("highCpuPct", highCpuPct);

  if (resumeRamPct >= suspendRamPct) {
    throw new RangeError("resumeRamPct must be less than suspendRamPct");
  }
  if (lowBatteryPct >= resumeBatteryPct) {
    throw new RangeError("lowBatteryPct must be less than resumeBatteryPct");
  }

  let ramSuspended = false;
  let batterySuspended = false;
  let lastSuspended = false;
  let lastThrottle = false;

  function evaluate({ ramUsedPct, cpuPct, batteryPct, onBattery } = {}) {
    if (typeof ramUsedPct === "number" && Number.isFinite(ramUsedPct)) {
      if (!ramSuspended && ramUsedPct >= suspendRamPct) {
        ramSuspended = true;
      } else if (ramSuspended && ramUsedPct <= resumeRamPct) {
        ramSuspended = false;
      }
    }

    if (onBattery === false) {
      batterySuspended = false;
    } else if (onBattery === true && typeof batteryPct === "number" && Number.isFinite(batteryPct)) {
      if (!batterySuspended && batteryPct <= lowBatteryPct) {
        batterySuspended = true;
      } else if (batterySuspended && batteryPct >= resumeBatteryPct) {
        batterySuspended = false;
      }
    }

    const cpuHigh = typeof cpuPct === "number" && Number.isFinite(cpuPct) && cpuPct >= highCpuPct;

    const reasons = [];
    if (ramSuspended) {
      reasons.push("ram-pressure");
    }
    if (batterySuspended) {
      reasons.push("low-battery");
    }
    if (cpuHigh) {
      reasons.push("high-cpu");
    }

    const suspendCognitive = ramSuspended || batterySuspended;
    const throttle = suspendCognitive || cpuHigh;
    const changed = suspendCognitive !== lastSuspended || throttle !== lastThrottle;

    lastSuspended = suspendCognitive;
    lastThrottle = throttle;

    return { throttle, suspendCognitive, reasons, changed };
  }

  return { evaluate };
}
