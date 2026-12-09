import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { IPC, type AssistantEvent, type LemoAPI, type WindowEvent } from "../shared/types";

const api: LemoAPI = {
  sendMessage: (text) => ipcRenderer.send(IPC.sendMessage, text),
  stop: () => ipcRenderer.send(IPC.stop),
  newConversation: () => ipcRenderer.send(IPC.newConversation),
  respondApproval: (id, approved) => ipcRenderer.send(IPC.respondApproval, id, approved),
  getSettings: () => ipcRenderer.invoke(IPC.getSettings),
  saveSettings: (patch) => ipcRenderer.invoke(IPC.saveSettings, patch),
  onAssistantEvent: (cb) => {
    const h = (_e: IpcRendererEvent, ev: AssistantEvent) => cb(ev);
    ipcRenderer.on(IPC.assistantEvent, h);
    return () => ipcRenderer.removeListener(IPC.assistantEvent, h);
  },
  onWindowEvent: (cb) => {
    const h = (_e: IpcRendererEvent, ev: WindowEvent) => cb(ev);
    ipcRenderer.on(IPC.windowEvent, h);
    return () => ipcRenderer.removeListener(IPC.windowEvent, h);
  },
  notifyActivity: () => ipcRenderer.send(IPC.activity),
  setInteractive: (interactive) => ipcRenderer.send(IPC.setInteractive, interactive),
  moveWindowBy: (dx, dy) => ipcRenderer.send(IPC.moveWindowBy, dx, dy),
  hideDone: () => ipcRenderer.send(IPC.hideDone),
  requestHide: () => ipcRenderer.send(IPC.requestHide),
  quit: () => ipcRenderer.send(IPC.quit),
};

contextBridge.exposeInMainWorld("lemo", api);
