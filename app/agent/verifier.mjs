function isPlainObject(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function matchesUiaNode(node, spec) {
  if (typeof node !== "object" || node === null) {
    return false;
  }
  if (typeof node.name !== "string") {
    return false;
  }
  if (node.name.toLowerCase() !== spec.name.toLowerCase()) {
    return false;
  }
  if (spec.controlType !== undefined) {
    if (typeof node.controlType !== "string") {
      return false;
    }
    if (node.controlType.toLowerCase() !== spec.controlType.toLowerCase()) {
      return false;
    }
  }
  return true;
}

function parseNameSpec(raw) {
  if (isNonEmptyString(raw)) {
    return { name: raw, controlType: undefined };
  }
  if (isPlainObject(raw) && isNonEmptyString(raw.name)) {
    if (raw.controlType !== undefined && !isNonEmptyString(raw.controlType)) {
      return null;
    }
    return { name: raw.name, controlType: raw.controlType };
  }
  return null;
}

export function createVerifier({ maxConsecutiveNoChange = 3 } = {}) {
  if (!Number.isInteger(maxConsecutiveNoChange) || maxConsecutiveNoChange <= 0) {
    throw new RangeError("maxConsecutiveNoChange must be a positive integer");
  }

  let lastAckSignature = null;
  let lastAckTs = null;
  let stallSignature = null;
  let stallFrameHash = null;
  let stallCount = 0;

  function recordAck(actionSignature, ackTs) {
    if (typeof ackTs !== "number" || !Number.isFinite(ackTs)) {
      throw new TypeError("ackTs must be a finite number");
    }
    lastAckSignature = actionSignature;
    lastAckTs = ackTs;
  }

  function verifyFreshFrame(frameTs, frameHash) {
    if (typeof frameTs !== "number" || !Number.isFinite(frameTs)) {
      return { ok: false, reason: "missing-observation" };
    }
    if (!isNonEmptyString(frameHash)) {
      return { ok: false, reason: "missing-observation" };
    }
    if (lastAckTs !== null && frameTs <= lastAckTs) {
      return { ok: false, reason: "stale-frame" };
    }
    return { ok: true };
  }

  function verifyPostcondition({ expected, actualUia, actualWindow } = {}) {
    if (!isPlainObject(expected) || Object.keys(expected).length === 0) {
      return { ok: false, reasons: ["no-semantic-postcondition"] };
    }

    const reasons = [];
    let checkedAnySemantic = false;

    if (expected.windowTitleIncludes !== undefined) {
      checkedAnySemantic = true;
      if (!isNonEmptyString(expected.windowTitleIncludes)) {
        reasons.push("invalid-window-title-expectation");
      } else if (
        typeof actualWindow?.title !== "string" ||
        !actualWindow.title.toLowerCase().includes(expected.windowTitleIncludes.toLowerCase())
      ) {
        reasons.push("window-title-mismatch");
      }
    }

    if (expected.processName !== undefined) {
      checkedAnySemantic = true;
      if (!isNonEmptyString(expected.processName)) {
        reasons.push("invalid-process-name-expectation");
      } else if (
        typeof actualWindow?.processName !== "string" ||
        actualWindow.processName.toLowerCase() !== expected.processName.toLowerCase()
      ) {
        reasons.push("process-name-mismatch");
      }
    }

    if (expected.uiaPresentName !== undefined) {
      checkedAnySemantic = true;
      const spec = parseNameSpec(expected.uiaPresentName);
      if (!spec) {
        reasons.push("invalid-uia-present-expectation");
      } else if (!Array.isArray(actualUia)) {
        reasons.push("missing-uia-observation");
      } else if (!actualUia.some(node => matchesUiaNode(node, spec))) {
        reasons.push("uia-name-not-found");
      }
    }

    if (expected.uiaAbsentName !== undefined) {
      checkedAnySemantic = true;
      const spec = parseNameSpec(expected.uiaAbsentName);
      if (!spec) {
        reasons.push("invalid-uia-absent-expectation");
      } else if (!Array.isArray(actualUia)) {
        reasons.push("missing-uia-observation");
      } else if (actualUia.some(node => matchesUiaNode(node, spec))) {
        reasons.push("uia-name-still-present");
      }
    }

    if (expected.uiaValueEquals !== undefined) {
      checkedAnySemantic = true;
      const raw = expected.uiaValueEquals;
      if (
        !isPlainObject(raw) ||
        !isNonEmptyString(raw.name) ||
        (raw.controlType !== undefined && !isNonEmptyString(raw.controlType)) ||
        !("value" in raw)
      ) {
        reasons.push("invalid-uia-value-expectation");
      } else if (!Array.isArray(actualUia)) {
        reasons.push("missing-uia-observation");
      } else {
        const spec = { name: raw.name, controlType: raw.controlType };
        const matched = actualUia.some(node => matchesUiaNode(node, spec) && node.value === raw.value);
        if (!matched) {
          reasons.push("uia-value-mismatch");
        }
      }
    }

    if (!checkedAnySemantic) {
      return { ok: false, reasons: ["no-semantic-postcondition"] };
    }

    return { ok: reasons.length === 0, reasons };
  }

  function detectStall(actionSignature, frameHash) {
    if (actionSignature === stallSignature && frameHash === stallFrameHash) {
      stallCount += 1;
    } else {
      stallSignature = actionSignature;
      stallFrameHash = frameHash;
      stallCount = 1;
    }
    return {
      stalled: stallCount >= maxConsecutiveNoChange,
      count: stallCount,
    };
  }

  function getLastAck() {
    if (lastAckTs === null) {
      return null;
    }
    return { actionSignature: lastAckSignature, ackTs: lastAckTs };
  }

  return {
    recordAck,
    verifyFreshFrame,
    verifyPostcondition,
    detectStall,
    getLastAck,
  };
}
