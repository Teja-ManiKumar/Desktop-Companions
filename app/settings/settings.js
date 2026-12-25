let state = null;
let pendingToggle = null;

const charTabs = document.getElementById("char-tabs");
const capList = document.getElementById("cap-list");
const noticeEl = document.getElementById("notice");
const summaryEnabled = document.getElementById("summary-enabled");
const summaryDownload = document.getElementById("summary-download");
const summaryResources = document.getElementById("summary-resources");
const summaryTeardown = document.getElementById("summary-teardown");
const permDialog = document.getElementById("perm-dialog");
const permTitle = document.getElementById("perm-title");
const permList = document.getElementById("perm-list");
const tier0Input = document.getElementById("tier0-input");

function fmtBytes(bytes) {
  if (bytes === null || bytes === undefined) return "unknown size";
  if (bytes === 0) return "0 MB";
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  return `${(bytes / 1e6).toFixed(0)} MB`;
}

function render(snapshot) {
  if (!snapshot) return;
  state = snapshot;

  charTabs.textContent = "";
  for (const ch of snapshot.characters) {
    const btn = document.createElement("button");
    btn.role = "tab";
    btn.textContent = ch.name;
    btn.setAttribute("aria-selected", ch.id === snapshot.instanceId ? "true" : "false");
    btn.addEventListener("click", async () => {
      const res = await window.companionSettings.selectCharacter(ch.id);
      if (res?.snapshot) render(res.snapshot);
    });
    charTabs.appendChild(btn);
  }

  for (const btn of document.querySelectorAll("[data-preset]")) {
    btn.classList.toggle("active", btn.dataset.preset === snapshot.preset);
  }

  summaryEnabled.textContent = `Enabled: ${snapshot.activeCount}/${snapshot.totalCount}`;
  const unknownNote = snapshot.unknownDownloadCount > 0 ? ` (+${snapshot.unknownDownloadCount} unmeasured)` : "";
  summaryDownload.textContent = `Known downloads: ${fmtBytes(snapshot.knownDownloadBytes)}${unknownNote}`;
  summaryResources.textContent = `RSS: ${snapshot.resources.rssMB.toFixed(1)} MB · Timers: ${snapshot.resources.activeTimers}`;
  summaryTeardown.textContent = snapshot.emergencyStopped
    ? "State: EMERGENCY STOPPED"
    : snapshot.quarantined
      ? "State: QUARANTINED"
      : `State: ${snapshot.teardownStatus}`;

  if (snapshot.lastNotice?.message) {
    noticeEl.hidden = false;
    noticeEl.textContent = snapshot.lastNotice.message;
    noticeEl.className = snapshot.lastNotice.kind || "info";
  } else {
    noticeEl.hidden = true;
  }

  capList.textContent = "";
  for (const cap of snapshot.capabilities) {
    const li = document.createElement("li");
    li.className = `card${cap.enabled ? " enabled" : ""}`;

    const head = document.createElement("div");
    head.className = "card-head";
    const title = document.createElement("span");
    title.className = "card-title";
    title.textContent = cap.title;

    const btn = document.createElement("button");
    btn.className = `toggle-btn${cap.enabled ? " on" : ""}`;
    btn.textContent = cap.enabled ? "Disable" : "Enable";
    btn.disabled = !cap.supported || (!cap.enabled && cap.installStatus === "not-installed");
    btn.addEventListener("click", () => handleToggle(cap));
    head.append(title, btn);

    const badges = document.createElement("div");
    badges.className = "badges";
    const stBadge = document.createElement("span");
    stBadge.className = `badge ${cap.supported ? cap.runtimeState : "unsupported"}`;
    stBadge.textContent = cap.supported ? cap.runtimeState : "unsupported OS";
    badges.appendChild(stBadge);

    if (cap.installStatus === "not-installed") {
      const packBadge = document.createElement("span");
      packBadge.className = "badge not-installed";
      packBadge.textContent = "pack not installed";
      badges.appendChild(packBadge);
    }

    const resBadge = document.createElement("span");
    resBadge.className = "badge";
    resBadge.textContent = `RAM: ${cap.resourceClass} · DL: ${fmtBytes(cap.estimatedDownloadBytes)}`;
    badges.appendChild(resBadge);

    const meta = document.createElement("div");
    meta.className = "meta";
    const parts = [];
    if (cap.dependencies.length > 0) parts.push(`Needs: ${cap.dependencies.join(", ")}`);
    if (cap.permissions.length > 0) parts.push(`Permissions: ${cap.permissions.join(", ")}`);
    if (cap.optionalNote) parts.push(cap.optionalNote);
    meta.textContent = parts.join(" · ") || "No extra permissions or dependencies.";

    li.append(head, badges, meta);
    if (cap.lastError) {
      const errEl = document.createElement("div");
      errEl.className = "card-error";
      errEl.textContent = `Error: ${cap.lastError}`;
      li.appendChild(errEl);
    }
    capList.appendChild(li);
  }
}

async function handleToggle(cap) {
  if (!state) return;
  if (cap.enabled) {
    const res = await window.companionSettings.toggle(state.instanceId, cap.id, false, []);
    if (res?.snapshot) render(res.snapshot);
    return;
  }
  if (cap.permissions.length > 0) {
    pendingToggle = cap;
    permTitle.textContent = `Approve permissions for ${cap.title}`;
    permList.textContent = "";
    for (const p of cap.permissionDescriptions) {
      const li = document.createElement("li");
      li.textContent = p.label;
      permList.appendChild(li);
    }
    permDialog.showModal();
    return;
  }
  const res = await window.companionSettings.toggle(state.instanceId, cap.id, true, []);
  if (res?.snapshot) render(res.snapshot);
}

document.getElementById("perm-cancel").addEventListener("click", () => {
  pendingToggle = null;
  permDialog.close();
});

document.getElementById("perm-approve").addEventListener("click", async () => {
  const pending = pendingToggle;
  pendingToggle = null;
  permDialog.close();
  if (!pending || !state) return;
  const res = pending.preset
    ? await window.companionSettings.applyPreset(state.instanceId, pending.preset, pending.permissions)
    : await window.companionSettings.toggle(state.instanceId, pending.id, true, pending.permissions);
  if (res?.snapshot) render(res.snapshot);
});

document.getElementById("restore-classic").addEventListener("click", async () => {
  if (!state) return;
  const res = await window.companionSettings.restoreClassic(state.instanceId);
  if (res?.snapshot) render(res.snapshot);
});

document.getElementById("emergency-stop").addEventListener("click", async () => {
  const res = await window.companionSettings.emergencyStop("user-button");
  if (res?.snapshot) render(res.snapshot);
});

for (const btn of document.querySelectorAll("[data-preset]")) {
  btn.addEventListener("click", async () => {
    if (!state) return;
    const preset = btn.dataset.preset;
    const res = await window.companionSettings.applyPreset(state.instanceId, preset, []);
    if (!res?.ok && res?.reason === "preset-requirements-unmet" && Array.isArray(res.missing)) {
      const needed = [...new Set(res.missing.flatMap(m => m.missingPerms || []))];
      const blocking = res.missing.filter(m => !m.supported || !m.installed);
      if (needed.length > 0 && blocking.length === 0) {
        pendingToggle = { preset, permissions: needed };
        permTitle.textContent = `Approve permissions for "${preset}" preset`;
        permList.textContent = "";
        for (const p of needed) {
          const li = document.createElement("li");
          li.textContent = p;
          permList.appendChild(li);
        }
        permDialog.showModal();
        return;
      }
    }
    if (res?.snapshot) render(res.snapshot);
  });
}

document.getElementById("tier0-run").addEventListener("click", async () => {
  if (!state) return;
  const text = tier0Input.value.trim();
  if (!text) return;
  const res = await window.companionSettings.runCommand(state.instanceId, text);
  if (res?.ok) tier0Input.value = "";
  if (res?.snapshot) render(res.snapshot);
});

tier0Input.addEventListener("keydown", event => {
  if (event.key === "Enter") document.getElementById("tier0-run").click();
});

window.companionSettings.onState(render);
