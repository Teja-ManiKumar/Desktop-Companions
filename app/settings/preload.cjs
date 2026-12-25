const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("companionSettings", {
  onState(callback) {
    ipcRenderer.on("settings:state", (_event, snapshot) => callback(snapshot));
  },
  refresh: instanceId => ipcRenderer.invoke("settings:refresh", { instanceId }),
  selectCharacter: instanceId => ipcRenderer.invoke("settings:select-character", { instanceId }),
  toggle: (instanceId, capabilityId, enabled, approvedPermissions = []) =>
    ipcRenderer.invoke("settings:toggle", { instanceId, capabilityId, enabled, approvedPermissions }),
  applyPreset: (instanceId, preset, approvedPermissions = []) =>
    ipcRenderer.invoke("settings:apply-preset", { instanceId, preset, approvedPermissions }),
  restoreClassic: instanceId => ipcRenderer.invoke("settings:restore-classic", { instanceId }),
  emergencyStop: (reason = "user-button") => ipcRenderer.invoke("settings:emergency-stop", { reason }),
  runCommand: (instanceId, text) => ipcRenderer.invoke("settings:command", { instanceId, text }),
  chat: (instanceId, text) => ipcRenderer.invoke("settings:chat", { instanceId, text }),
  memoryList: (instanceId, query = "") => ipcRenderer.invoke("settings:memory-list", { instanceId, query }),
  memoryAdd: (instanceId, type, key, content) => ipcRenderer.invoke("settings:memory-add", { instanceId, type, key, content }),
  memoryDelete: (instanceId, id) => ipcRenderer.invoke("settings:memory-delete", { instanceId, id }),
  memoryExport: instanceId => ipcRenderer.invoke("settings:memory-export", { instanceId }),
  goalsList: instanceId => ipcRenderer.invoke("settings:goals-list", { instanceId }),
  goalsCancel: (instanceId, id) => ipcRenderer.invoke("settings:goals-cancel", { instanceId, id }),
  setPreferences: (instanceId, prefs) => ipcRenderer.invoke("settings:set-preferences", { instanceId, prefs }),
});
