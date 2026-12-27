import { BrowserWindow, ipcMain, screen } from "electron";
import { fileURLToPath } from "node:url";

const CHANNELS = [
  "settings:refresh",
  "settings:select-character",
  "settings:toggle",
  "settings:apply-preset",
  "settings:restore-classic",
  "settings:emergency-stop",
  "settings:command",
  "settings:chat",
  "settings:memory-list",
  "settings:memory-add",
  "settings:memory-delete",
  "settings:memory-export",
  "settings:goals-list",
  "settings:goals-cancel",
  "settings:set-preferences",
];

export function createSettingsWindow({ icon, controller, getActiveCharacter }) {
  let window;
  let currentInstanceId = null;

  function publish(instanceId = currentInstanceId ?? getActiveCharacter()) {
    if (window && !window.isDestroyed() && !window.webContents.isLoadingMainFrame()) {
      currentInstanceId = instanceId;
      window.webContents.send("settings:state", controller.getSnapshot(instanceId));
    }
  }

  for (const channel of CHANNELS) {
    ipcMain.handle(channel, async (event, payload) => {
      const senderId = event.sender?.id;
      const isMainFrame = Boolean(window && !window.isDestroyed() && event.senderFrame && event.senderFrame === window.webContents.mainFrame);
      const frameUrl = event.senderFrame?.url ?? "";
      const result = await controller.handleIpc({
        senderId,
        frameUrl,
        isMainFrame,
        channel,
        payload,
      });
      if (result?.snapshot?.instanceId) {
        currentInstanceId = result.snapshot.instanceId;
      }
      return result;
    });
  }

  function open(instanceId = getActiveCharacter()) {
    currentInstanceId = instanceId;
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      publish(instanceId);
      return;
    }
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const width = Math.min(920, workArea.width - 24);
    const height = Math.min(720, workArea.height - 36);
    window = new BrowserWindow({
      icon,
      width,
      height,
      minWidth: 420,
      minHeight: 420,
      x: workArea.x + Math.round((workArea.width - width) / 2),
      y: workArea.y + Math.round((workArea.height - height) / 2),
      title: "Capability Settings",
      show: false,
      backgroundColor: "#f7f8fc",
      webPreferences: {
        preload: fileURLToPath(new URL("./preload.cjs", import.meta.url)),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    if (process.platform !== "darwin") window.removeMenu();
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", event => event.preventDefault());
    window.webContents.on("will-redirect", event => event.preventDefault());
    window.webContents.on("did-finish-load", () => {
      publish(currentInstanceId);
    });
    window.once("ready-to-show", () => {
      window.show();
      if (!window.isVisible() && !window.isMinimized()) {
        window.showInactive();
        window.focus();
      }
    });
    window.on("closed", () => { window = undefined; });
    void window.loadFile(fileURLToPath(new URL("./index.html", import.meta.url)));
  }

  function getAllowedSenderIds() {
    const id = window && !window.isDestroyed() ? window.webContents.id : null;
    return id === null ? new Set() : new Set([id]);
  }

  return { open, publish, getAllowedSenderIds };
}
