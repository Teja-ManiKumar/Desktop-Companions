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
      if (res?.snapshot) {
        render(res.snapshot);
        document.getElementById("chat-log").textContent = "";
        const activeView = document.querySelector("[data-view][aria-selected='true']")?.dataset?.view;
        if (activeView === "memory" || activeView === "goals") void showView(activeView);
      }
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
  document.getElementById("chat-log").textContent = "";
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

// View tabs
const VIEW_IDS = ["capabilities", "chat", "memory", "goals"];
async function showView(name) {
  for (const v of VIEW_IDS) {
    document.getElementById(`view-${v}`).hidden = v !== name;
  }
  for (const btn of document.querySelectorAll("[data-view]")) {
    btn.setAttribute("aria-selected", btn.dataset.view === name ? "true" : "false");
  }
  if (!state) return;
  if (name === "memory") {
    const res = await window.companionSettings.memoryList(state.instanceId, "");
    renderMemories(res?.items ?? []);
  } else if (name === "goals") {
    const res = await window.companionSettings.goalsList(state.instanceId);
    renderGoals(res?.goals ?? []);
  }
}

for (const btn of document.querySelectorAll("[data-view]")) {
  btn.addEventListener("click", () => showView(btn.dataset.view));
}

function appendChat(cls, text) {
  const box = document.getElementById("chat-log");
  const el = document.createElement("div");
  el.className = `msg ${cls}`;
  el.textContent = text;
  box.appendChild(el);
  box.scrollTop = box.scrollHeight;
}

document.getElementById("chat-send").addEventListener("click", async () => {
  if (!state) return;
  const input = document.getElementById("chat-input");
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  appendChat("user", text);
  const res = await window.companionSettings.chat(state.instanceId, text);
  if (res?.ok) appendChat("assistant", `[Tier ${res.tier}] ${res.reply}`);
  else appendChat("error", `Unavailable (${res?.reason ?? "error"})`);
  if (res?.snapshot) render(res.snapshot);
});

document.getElementById("chat-input").addEventListener("keydown", event => {
  if (event.key === "Enter") document.getElementById("chat-send").click();
});

function renderMemories(items) {
  const list = document.getElementById("mem-list");
  list.textContent = "";
  if (!items.length) {
    const li = document.createElement("li");
    li.className = "hint";
    li.textContent = "No saved memories for this character.";
    list.appendChild(li);
    return;
  }
  for (const item of items) {
    const li = document.createElement("li");
    li.className = "simple-item";
    const text = document.createElement("div");
    const strong = document.createElement("strong");
    strong.textContent = `[${item.type}] ${item.key}: `;
    text.appendChild(strong);
    text.appendChild(document.createTextNode(item.content));
    const del = document.createElement("button");
    del.className = "secondary";
    del.textContent = "Delete";
    del.addEventListener("click", async () => {
      const res = await window.companionSettings.memoryDelete(state.instanceId, item.id);
      renderMemories(res?.items ?? []);
    });
    li.append(text, del);
    list.appendChild(li);
  }
}

document.getElementById("mem-add").addEventListener("click", async () => {
  if (!state) return;
  const key = document.getElementById("mem-key").value.trim();
  const content = document.getElementById("mem-content").value.trim();
  if (!key || !content) return;
  const res = await window.companionSettings.memoryAdd(state.instanceId, "semantic", key, content);
  if (res?.ok) {
    document.getElementById("mem-key").value = "";
    document.getElementById("mem-content").value = "";
    renderMemories(res.items ?? []);
  } else {
    noticeEl.hidden = false;
    noticeEl.className = "error";
    noticeEl.textContent = `Could not save memory: ${res?.reason ?? "error"}`;
  }
});

document.getElementById("mem-export").addEventListener("click", async () => {
  if (!state) return;
  const res = await window.companionSettings.memoryExport(state.instanceId);
  if (!res?.ok) {
    noticeEl.hidden = false;
    noticeEl.className = "error";
    noticeEl.textContent = `Export failed: ${res?.reason ?? "error"}`;
    return;
  }
  const blob = new Blob([JSON.stringify(res.exported ?? [], null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `memories-${state.instanceId}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  noticeEl.hidden = false;
  noticeEl.className = "info";
  noticeEl.textContent = `Downloaded ${(res.exported ?? []).length} memory records for ${state.instanceId}.`;
});

function renderGoals(goals) {
  const list = document.getElementById("goals-list");
  list.textContent = "";
  if (!goals.length) {
    const li = document.createElement("li");
    li.className = "hint";
    li.textContent = "No timers, reminders, or goals for this character.";
    list.appendChild(li);
    return;
  }
  for (const g of goals) {
    const li = document.createElement("li");
    li.className = "simple-item";
    const info = document.createElement("span");
    info.textContent = `[${g.status}] ${g.kind}: ${g.title}`;
    li.appendChild(info);
    if (["pending", "active", "waiting_event", "paused", "uncertain"].includes(g.status)) {
      const btn = document.createElement("button");
      btn.className = "secondary";
      btn.textContent = "Cancel";
      btn.addEventListener("click", async () => {
        const res = await window.companionSettings.goalsCancel(state.instanceId, g.id);
        renderGoals(res?.goals ?? []);
      });
      li.appendChild(btn);
    }
    list.appendChild(li);
  }
}

window.companionSettings.onState(render);
