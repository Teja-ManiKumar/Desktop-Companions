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
});
