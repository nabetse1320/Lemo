// Preload de la ventana «Pantalla de <host>»: solo lo que necesita esa página (nada del resto de Lemo).
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { VIEWER_IPC, type ViewerUpdate } from "../shared/types";

export interface ViewerAPI {
  onUpdate(cb: (u: ViewerUpdate) => void): void;
  takeControl(): Promise<void>;
  setPinned(pinned: boolean): void;
}

const api: ViewerAPI = {
  onUpdate: (cb) => {
    ipcRenderer.on(VIEWER_IPC.update, (_e: IpcRendererEvent, u: ViewerUpdate) => cb(u));
    ipcRenderer.send(VIEWER_IPC.ready);
  },
  takeControl: () => ipcRenderer.invoke(VIEWER_IPC.takeControl),
  setPinned: (pinned) => ipcRenderer.send(VIEWER_IPC.setPinned, pinned),
};

contextBridge.exposeInMainWorld("lemoViewer", api);
