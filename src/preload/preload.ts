import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron";
import { IPC, type AssistantEvent, type CameraRequest, type HostStatus, type LemoAPI, type McpServerView, type WhisperNativeProgress, type WindowEvent } from "../shared/types";
import type { LocalVoicesState } from "../shared/local-voice";

const api: LemoAPI = {
  sendMessage: (text, options) => ipcRenderer.send(IPC.sendMessage, text, options),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
  onCameraRequest: (cb) => {
    const h = (_e: IpcRendererEvent, req: CameraRequest) => cb(req);
    ipcRenderer.on(IPC.cameraRequest, h);
    return () => ipcRenderer.removeListener(IPC.cameraRequest, h);
  },
  cameraResult: (id, result) => ipcRenderer.send(IPC.cameraResult, id, result),
  stop: () => ipcRenderer.send(IPC.stop),
  newConversation: () => ipcRenderer.send(IPC.newConversation),
  respondApproval: (id, approved, choice) => ipcRenderer.send(IPC.respondApproval, id, approved, choice),
  stopErrand: (id, host) => ipcRenderer.send(IPC.stopErrand, id, host),
  submitSecureForm: (id, values) => ipcRenderer.invoke(IPC.submitSecureForm, id, values),
  getSettings: () => ipcRenderer.invoke(IPC.getSettings),
  saveSettings: (patch) => ipcRenderer.invoke(IPC.saveSettings, patch),
  setApiKey: (provider, key) => ipcRenderer.invoke(IPC.setApiKey, provider, key),
  startOAuth: (provider) => ipcRenderer.invoke(IPC.startOAuth, provider),
  cancelOAuth: () => ipcRenderer.send(IPC.cancelOAuth),
  logout: (provider) => ipcRenderer.invoke(IPC.logout, provider),
  paceSummary: () => ipcRenderer.invoke(IPC.paceSummary),
  listModels: (provider, draft) => ipcRenderer.invoke(IPC.listModels, provider, draft),
  openExternal: (url) => ipcRenderer.send(IPC.openExternal, url),
  setSkillLearning: enabled => ipcRenderer.invoke(IPC.setSkillLearning, enabled),
  previewSkill: name => ipcRenderer.invoke(IPC.previewSkill, name),
  listSkills: () => ipcRenderer.invoke(IPC.listSkills),
  openSkills: () => ipcRenderer.invoke(IPC.openSkills),
  createSkill: source => ipcRenderer.invoke(IPC.createSkill, source),
  listMemories: () => ipcRenderer.invoke(IPC.listMemories),
  searchMemories: (query) => ipcRenderer.invoke(IPC.searchMemories, query),
  getExpressions: () => ipcRenderer.invoke(IPC.getExpressions),
  deleteMemory: (id) => ipcRenderer.invoke(IPC.deleteMemory, id),
  clearMemories: () => ipcRenderer.invoke(IPC.clearMemories),
  listDiary: (thread) => ipcRenderer.invoke(IPC.listDiary, thread),
  saveDiary: (id, text) => ipcRenderer.invoke(IPC.saveDiary, id, text),
  deleteDiary: (thread, id) => ipcRenderer.invoke(IPC.deleteDiary, thread, id),
  setSearchKey: (key) => ipcRenderer.invoke(IPC.setSearchKey, key),
  openVoiceSettings: () => ipcRenderer.send(IPC.openVoiceSettings),
  localVoices: () => ipcRenderer.invoke(IPC.localVoices),
  downloadLocalVoice: (id) => ipcRenderer.invoke(IPC.downloadLocalVoice, id),
  cancelLocalVoiceDownload: (id) => ipcRenderer.send(IPC.cancelLocalVoiceDownload, id),
  importLocalVoice: () => ipcRenderer.invoke(IPC.importLocalVoice),
  removeLocalVoice: (id) => ipcRenderer.invoke(IPC.removeLocalVoice, id),
  prepareLocalVoice: (voiceName) => ipcRenderer.send(IPC.prepareLocalVoice, voiceName),
  speakLocalVoice: (voiceName, text, speed) => ipcRenderer.invoke(IPC.speakLocalVoice, voiceName, text, speed),
  cancelLocalVoice: () => ipcRenderer.send(IPC.cancelLocalVoice),
  onLocalVoices: (cb) => {
    const h = (_e: IpcRendererEvent, state: LocalVoicesState) => cb(state);
    ipcRenderer.on(IPC.localVoicesChanged, h);
    return () => ipcRenderer.removeListener(IPC.localVoicesChanged, h);
  },
  openWindowsSettings: (page) => ipcRenderer.send(IPC.openWindowsSettings, page),
  transcribeOpenAI: (wav) => ipcRenderer.invoke(IPC.transcribeOpenAI, wav),
  whisperNativeStatus: (model) => ipcRenderer.invoke(IPC.whisperNativeStatus, model),
  whisperNativePrepare: (model) => ipcRenderer.invoke(IPC.whisperNativePrepare, model),
  whisperNativeTranscribe: (model, audio) => ipcRenderer.invoke(IPC.whisperNativeTranscribe, model, audio),
  onWhisperNativeProgress: (cb) => {
    const h = (_e: IpcRendererEvent, p: WhisperNativeProgress) => cb(p);
    ipcRenderer.on(IPC.whisperNativeProgress, h);
    return () => ipcRenderer.removeListener(IPC.whisperNativeProgress, h);
  },
  windowsListen: () => ipcRenderer.invoke(IPC.windowsListen),
  setCallState: (active) => ipcRenderer.send(IPC.callState, active),
  windowsStopListening: () => ipcRenderer.send(IPC.windowsStopListening),
  listSessions: () => ipcRenderer.invoke(IPC.listSessions),
  openSession: (id) => ipcRenderer.invoke(IPC.openSession, id),
  startSession: () => ipcRenderer.invoke(IPC.startSession),
  currentMain: () => ipcRenderer.invoke(IPC.currentMain),
  mainPage: (before) => ipcRenderer.invoke(IPC.mainPage, before),
  deleteMainDay: (day) => ipcRenderer.invoke(IPC.deleteMainDay, day),
  saveBot: (draft, id) => ipcRenderer.invoke(IPC.saveBot, draft, id),
  deleteBot: (id) => ipcRenderer.invoke(IPC.deleteBot, id),
  saveGroup: (draft, id) => ipcRenderer.invoke(IPC.saveGroup, draft, id),
  deleteGroup: (id) => ipcRenderer.invoke(IPC.deleteGroup, id),
  deleteSession: (id) => ipcRenderer.invoke(IPC.deleteSession, id),
  clearSessions: () => ipcRenderer.invoke(IPC.clearSessions),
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
  pairHost: (address, code) => ipcRenderer.invoke(IPC.pairHost, address, code),
  unpairHost: () => ipcRenderer.invoke(IPC.unpairHost),
  getHostStatus: () => ipcRenderer.invoke(IPC.getHostStatus),
  syncHostNow: () => ipcRenderer.invoke(IPC.syncHostNow),
  hostBrainStatus: () => ipcRenderer.invoke(IPC.hostBrainStatus),
  hostBrainConnectChatGPT: () => ipcRenderer.invoke(IPC.hostBrainConnectChatGPT),
  hostBrainUseApiKey: (provider) => ipcRenderer.invoke(IPC.hostBrainUseApiKey, provider),
  hostBrainDisconnect: provider => ipcRenderer.invoke(IPC.hostBrainDisconnect, provider),
  hostBrainModels: provider => ipcRenderer.invoke(IPC.hostBrainModels, provider),
  hostBrainSelect: choice => ipcRenderer.invoke(IPC.hostBrainSelect, choice),
  hostPairPhone: () => ipcRenderer.invoke(IPC.hostPairPhone),
  listTasks: () => ipcRenderer.invoke(IPC.tasksList),
  updateTask: (id, patch) => ipcRenderer.invoke(IPC.tasksUpdate, id, patch),
  deleteTask: (id) => ipcRenderer.invoke(IPC.tasksDelete, id),
  runTask: (id) => ipcRenderer.invoke(IPC.tasksRun, id),
  taskRuns: (id) => ipcRenderer.invoke(IPC.tasksRuns, id),
  taskShot: (id, runId, n) => ipcRenderer.invoke(IPC.tasksShot, id, runId, n),
  downloadSharedFile: (id) => ipcRenderer.invoke(IPC.downloadSharedFile, id),
  sharedPreview: (id) => ipcRenderer.invoke(IPC.sharedPreview, id),
  sessionFiles: (sessionId) => ipcRenderer.invoke(IPC.sessionFiles, sessionId),
  openDownloadedFile: (path) => ipcRenderer.invoke(IPC.openDownloadedFile, path),
  showDownloadedFile: (path) => ipcRenderer.invoke(IPC.showDownloadedFile, path),
  openHostDesktop: () => ipcRenderer.invoke(IPC.openHostDesktop),
  pickVncViewer: () => ipcRenderer.invoke(IPC.pickVncViewer),
  detectVncViewer: () => ipcRenderer.invoke(IPC.detectVncViewer),
  getStartAtLogin: () => ipcRenderer.invoke(IPC.getStartAtLogin),
  checkForUpdate: () => ipcRenderer.invoke(IPC.checkForUpdate),
  openScreenViewer: () => ipcRenderer.send(IPC.openScreenViewer),
  installUpdate: () => ipcRenderer.invoke(IPC.installUpdate),
  setStartAtLogin: (on) => ipcRenderer.invoke(IPC.setStartAtLogin, on),
  openTigerVncDownload: () => ipcRenderer.send(IPC.openTigerVncDownload),
  onHostStatus: (cb) => {
    const h = (_e: IpcRendererEvent, s: HostStatus) => cb(s);
    ipcRenderer.on(IPC.hostStatus, h);
    return () => ipcRenderer.removeListener(IPC.hostStatus, h);
  },
  mcpList: () => ipcRenderer.invoke(IPC.mcpList),
  mcpSave: (input) => ipcRenderer.invoke(IPC.mcpSave, input),
  mcpRemove: (id) => ipcRenderer.invoke(IPC.mcpRemove, id),
  mcpSetEnabled: (id, enabled) => ipcRenderer.invoke(IPC.mcpSetEnabled, id, enabled),
  mcpConnect: (id) => ipcRenderer.invoke(IPC.mcpConnect, id),
  mcpSignOut: (id) => ipcRenderer.invoke(IPC.mcpSignOut, id),
  mcpCancelAuth: () => ipcRenderer.send(IPC.mcpCancelAuth),
  mcpHostEnable: (id) => ipcRenderer.invoke(IPC.mcpHostEnable, id),
  mcpHostDisable: (id) => ipcRenderer.invoke(IPC.mcpHostDisable, id),
  onMcpStatus: (cb) => {
    const h = (_e: IpcRendererEvent, s: McpServerView[]) => cb(s);
    ipcRenderer.on(IPC.mcpStatus, h);
    return () => ipcRenderer.removeListener(IPC.mcpStatus, h);
  },
  notifyActivity: () => ipcRenderer.send(IPC.activity),
  focusForKeyboard: () => ipcRenderer.send(IPC.focusForKeyboard),
  setOverlayRegions: (regions) => ipcRenderer.send(IPC.setOverlayRegions, regions),
  moveCharacterTo: (x, y, live) => ipcRenderer.send(IPC.moveCharacterTo, x, y, live),
  resizeChat: (width, height, done) => ipcRenderer.send(IPC.resizeChat, width, height, done),
  relayoutReady: () => ipcRenderer.send(IPC.relayoutReady),
  hideDone: () => ipcRenderer.send(IPC.hideDone),
  faceState: (state, tone) => ipcRenderer.send(IPC.faceState, state, tone),
  faceDevice: (command) => ipcRenderer.invoke(IPC.faceDevice, command),
  boardPanel: (command) => ipcRenderer.invoke(IPC.boardPanel, command),
  requestHide: () => ipcRenderer.send(IPC.requestHide),
  quit: () => ipcRenderer.send(IPC.quit),
};

contextBridge.exposeInMainWorld("lemo", api);
