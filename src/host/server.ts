// Servidor HTTPS de Lemo Host: rutas de host-protocol.ts, autenticación por token y límites.
import { createServer, type Server } from "node:https";
import { STATUS_CODES, type IncomingMessage, type ServerResponse } from "node:http";
import { connect, type Socket } from "node:net";
import { timingSafeEqual } from "node:crypto";
import { homedir } from "node:os";
import type { Duplex } from "node:stream";
import { mkdir, realpath } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ATTACHMENTS_MAX_COUNT, ATTACHMENT_MAX_BYTES, formatBytes, safeFileName } from "../shared/attachments";
import type { AgentUploadResponse } from "../shared/host-protocol";
import { agentInboxDir } from "./inbox";
import { pipeline } from "node:stream/promises";
import {
  AGENT_SSE_PING_MS,
  PC_RESULT_MAX_BYTES,
  PHONE_RESULT_MAX_BYTES,
  SCREEN_STREAM_CONTENT_TYPE,
  SCREEN_STREAM_FPS,
  HOST_COLLECTIONS,
  HOST_MAX_BODY_BYTES,
  HOST_PROTOCOL_VERSION,
  SEARCH_QUERY_MAX,
  SESSIONS_PAGE_MAX,
  TRANSFER_MAX_BYTES,
  VNC_UPGRADE_PROTOCOL,
  type VncInfo,
  type AgentEnvelope,
  type AgentSearchResponse,
  type AgentSendRequest,
  type AgentSessionFilesResponse,
  type BrainCredentials,
  type BrainSettingsPatch,
  type ExecRequest,
  type ExecResponse,
  type FsRequest,
  type HostCollection,
  type PairCodeResponse,
  type AddressesResponse,
  type PairResponse,
  type WhoAmIResponse,
} from "../shared/host-protocol";
import { BrainError, type AgentSubscription, type IBrain } from "./brain/types";
import {
  isInside,
  openForDownload,
  resolveForTransfer,
  runExec,
  runFs,
  checkedFs,
  streamToFile,
  ToolError,
  toolErrorStatus,
} from "../hands-core";
import {
  checkPairCode,
  consumePairCode,
  createDevice,
  type DeviceRecord,
  DeviceStore,
  formatPairCode,
  generatePairCode,
  savePairCode,
  sha256,
} from "./pairing";
import { lanAddresses, readScreenFps, readScreenSettings, readToolsEnabled, readVncPort, type HostContext, type HostPaths } from "./setup";
import { searchSessions } from "./search";
import { parseCursor, type SessionPageRequest } from "./session-list";
import type { HostStorage, PutOutcome, RecordCollection } from "./storage";
import { isDay, isSegment, MAIN_ID, segmentOf, threadOf } from "../shared/main-thread";
import { Thumbnailer } from "./thumbs";
import { parseActionBody, parseBatchBody, ScreenController, ScreenError, screenErrorStatus } from "./screen";
import { ScreenStreamer, type StreamEnd } from "./screen-stream";
import type { PushHub } from "./push/hub";
import { BrowserError, HostBrowser, parseBrowserRequest } from "./browser";
import { browserDownloadDir, uniqueFileName } from "./browser-downloads";
import { execContextFor, fsContextFor, hostFlavor, requireToolsEnabled, toolsInfo } from "./tools";
import { describeError, HOST_VERSION, HostError, isRecord, log, logError, SerialQueue } from "./util";

const PAIR_MAX_FAILURES = 5;
const PAIR_WINDOW_MS = 10 * 60 * 1000;
const TOUCH_INTERVAL_MS = 60 * 1000;
const DEFAULT_DEVICE_NAME = "Equipo";
const AUTH_MESSAGE = "Token no válido o revocado. Vuelve a emparejar este equipo.";
const PAIR_FAILED_MESSAGE = 'El código no es válido o caducó. Genera otro con «lemo-host pair».';
/** Cuerpo máximo de las rutas del cerebro (los textos los limita el propio cerebro). */
const BRAIN_MAX_BODY_BYTES = 64 * 1024;
/** Si un cliente SSE no lee y el búfer pasa de este tamaño, se corta la conexión (reconectará con after). */
const SSE_MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
/** Escritorio remoto: como mucho 4 túneles a la vez; conectar (o sondear) con x11vnc espera 1,5 s. */
const VNC_MAX_TUNNELS = 4;
const VNC_CONNECT_TIMEOUT_MS = 1500;
const SCREEN_OFF_MESSAGE = "La pantalla del host está desactivada. En el host: «lemo-host screen on».";
/** Dispositivo virtual del cerebro: solo con el token interno y desde loopback. Nunca se guarda ni se lista. */
const BRAIN_DEVICE_ID = "brain";
const BRAIN_DEVICE: DeviceRecord = {
  id: BRAIN_DEVICE_ID,
  name: "Cerebro de Lemo",
  tokenHash: "",
  createdAt: 0,
  lastSeenAt: 0,
};

export interface ServerDeps {
  ctx: HostContext;
  storage: HostStorage;
  devices: DeviceStore;
  screen: ScreenController;
  /** Pantalla en directo (quien para el host la cierra con dispose()). */
  streams?: ScreenStreamer;
  browser: HostBrowser;
  brain: IBrain;
  /** Avisos al móvil por FCM. */
  push: PushHub;
  /** Token interno que recibe el cerebro; solo vale desde loopback. */
  internalToken: string;
  /** Miniaturas (las pruebas cambian el ffmpeg). */
  thumbs?: Thumbnailer;
}

/** Límite de intentos de emparejamiento por IP: 5 fallos en 10 minutos. */
class PairLimiter {
  private readonly fails = new Map<string, { start: number; count: number }>();

  blocked(ip: string, now: number): boolean {
    const e = this.fails.get(ip);
    if (!e) return false;
    if (now - e.start >= PAIR_WINDOW_MS) {
      this.fails.delete(ip);
      return false;
    }
    return e.count >= PAIR_MAX_FAILURES;
  }

  failed(ip: string, now: number): void {
    const e = this.fails.get(ip);
    if (!e || now - e.start >= PAIR_WINDOW_MS) {
      this.fails.set(ip, { start: now, count: 1 });
    } else {
      e.count++;
    }
  }

  reset(ip: string): void {
    this.fails.delete(ip);
  }
}

type RouteName =
  | "ping"
  | "pair"
  | "whoami"
  | "unpair"
  | "index"
  | "get"
  | "put"
  | "delete"
  | "tools_info"
  | "tools_fs"
  | "tools_exec"
  | "download"
  | "thumb"
  | "upload"
  | "screen_info"
  | "screen_action"
  | "screen_batch"
  | "screen_stream"
  | "browser_action"
  | "vnc_info"
  | "addresses"
  | "pair_new"
  | "brain_status"
  | "brain_settings"
  | "brain_models"
  | "brain_selection"
  | "brain_credentials"
  | "brain_disconnect"
  | "brain_mcp"
  | "agent_sessions"
  | "agent_session_files"
  | "agent_main"
  | "agent_bots"
  | "agent_groups"
  | "agent_search"
  | "agent_send"
  | "agent_upload"
  | "agent_stop"
  | "agent_approval"
  | "agent_events"
  | "agent_push"
  | "agent_push_ack"
  | "agent_phone_status"
  | "agent_phone_result"
  | "agent_phone_secret"
  | "agent_secure_form"
  | "agent_phone_adb"
  | "agent_pc_status"
  | "agent_pc_result"
  | "agent_pc_approval"
  | "tasks"
  | "task"
  | "task_run"
  | "task_runs"
  | "task_shot";

interface Route {
  name: RouteName;
  pattern: string;
  methods: string[];
  collection?: HostCollection;
  id?: string;
  /** Solo task_shot: id de la ejecución y n de la captura (texto de la ruta). */
  runId?: string;
  shot?: string;
}

/** Resuelve la ruta; null = no existe. */
function resolveRoute(path: string): Route | null {
  const parts = path.replace(/\/+$/, "").split("/");
  if (parts[1] !== "v1") return null;
  const rest = parts.slice(2);

  if (rest.length === 1) {
    switch (rest[0]) {
      case "ping":
        return { name: "ping", pattern: "/v1/ping", methods: ["GET"] };
      case "pair":
        return { name: "pair", pattern: "/v1/pair", methods: ["POST"] };
      case "whoami":
        return { name: "whoami", pattern: "/v1/whoami", methods: ["GET"] };
      case "unpair":
        return { name: "unpair", pattern: "/v1/unpair", methods: ["POST"] };
      case "addresses":
        return { name: "addresses", pattern: "/v1/addresses", methods: ["GET"] };
      case "tasks":
        return { name: "tasks", pattern: "/v1/tasks", methods: ["GET", "POST"] };
      default:
        return null;
    }
  }

  if (rest[0] === "tools") {
    if (rest.length !== 2) return null;
    switch (rest[1]) {
      case "info":
        return { name: "tools_info", pattern: "/v1/tools/info", methods: ["GET"] };
      case "fs":
        return { name: "tools_fs", pattern: "/v1/tools/fs", methods: ["POST"] };
      case "exec":
        return { name: "tools_exec", pattern: "/v1/tools/exec", methods: ["POST"] };
      case "download":
        return { name: "download", pattern: "/v1/tools/download", methods: ["GET"] };
      case "thumb":
        return { name: "thumb", pattern: "/v1/tools/thumb", methods: ["GET"] };
      case "upload":
        return { name: "upload", pattern: "/v1/tools/upload", methods: ["PUT"] };
      default:
        return null;
    }
  }

  if (rest[0] === "screen") {
    if (rest.length !== 2) return null;
    switch (rest[1]) {
      case "info":
        return { name: "screen_info", pattern: "/v1/screen/info", methods: ["GET"] };
      case "action":
        return { name: "screen_action", pattern: "/v1/screen/action", methods: ["POST"] };
      case "batch":
        return { name: "screen_batch", pattern: "/v1/screen/batch", methods: ["POST"] };
      case "stream":
        return { name: "screen_stream", pattern: "/v1/screen/stream", methods: ["GET"] };
      default:
        return null;
    }
  }

  if (rest[0] === "browser") {
    if (rest.length !== 2 || rest[1] !== "action") return null;
    return { name: "browser_action", pattern: "/v1/browser/action", methods: ["POST"] };
  }

  if (rest[0] === "vnc") {
    // /v1/vnc/tunnel no es una ruta normal: lo atiende el evento «upgrade».
    if (rest.length !== 2 || rest[1] !== "info") return null;
    return { name: "vnc_info", pattern: "/v1/vnc/info", methods: ["GET"] };
  }

  if (rest[0] === "pair") {
    if (rest.length !== 2 || rest[1] !== "new") return null;
    return { name: "pair_new", pattern: "/v1/pair/new", methods: ["POST"] };
  }

  if (rest[0] === "brain") {
    if (rest.length !== 2) return null;
    switch (rest[1]) {
      case "status":
        return { name: "brain_status", pattern: "/v1/brain/status", methods: ["GET"] };
      case "models":
        return { name: "brain_models", pattern: "/v1/brain/models", methods: ["POST"] };
      case "selection":
        return { name: "brain_selection", pattern: "/v1/brain/selection", methods: ["PUT"] };
      case "settings":
        return { name: "brain_settings", pattern: "/v1/brain/settings", methods: ["PUT"] };
      case "disconnect":
        return { name: "brain_disconnect", pattern: "/v1/brain/disconnect", methods: ["POST"] };
      case "credentials":
        return {
          name: "brain_credentials",
          pattern: "/v1/brain/credentials",
          methods: ["PUT", "DELETE"],
        };
      case "mcp":
        return { name: "brain_mcp", pattern: "/v1/brain/mcp", methods: ["GET", "PUT", "DELETE"] };
      default:
        return null;
    }
  }

  if (rest[0] === "agent") {
    if (rest.length === 3 && rest[1] === "phone") {
      if (rest[2] === "status") return { name: "agent_phone_status", pattern: "/v1/agent/phone/status", methods: ["POST"] };
      if (rest[2] === "result") return { name: "agent_phone_result", pattern: "/v1/agent/phone/result", methods: ["POST"] };
      if (rest[2] === "adb") return { name: "agent_phone_adb", pattern: "/v1/agent/phone/adb", methods: ["GET", "POST"] };
      if (rest[2] === "secret") return { name: "agent_phone_secret", pattern: "/v1/agent/phone/secret", methods: ["POST"] };
    }
    if (rest.length === 3 && rest[1] === "pc") {
      if (rest[2] === "status") return { name: "agent_pc_status", pattern: "/v1/agent/pc/status", methods: ["POST"] };
      if (rest[2] === "result") return { name: "agent_pc_result", pattern: "/v1/agent/pc/result", methods: ["POST"] };
      if (rest[2] === "approval") return { name: "agent_pc_approval", pattern: "/v1/agent/pc/approval", methods: ["POST"] };
      return null;
    }
    if (rest.length === 3 && rest[1] === "push" && rest[2] === "ack") {
      return { name: "agent_push_ack", pattern: "/v1/agent/push/ack", methods: ["POST"] };
    }
    if (rest.length === 4 && rest[1] === "sessions" && rest[3] === "files") {
      return { name: "agent_session_files", pattern: "/v1/agent/sessions/:id/files", methods: ["GET"], id: rest[2] };
    }
    if (rest.length !== 2) return null;
    switch (rest[1]) {
      case "search":
        return { name: "agent_search", pattern: "/v1/agent/search", methods: ["POST"] };
      case "main":
        return { name: "agent_main", pattern: "/v1/agent/main", methods: ["GET", "DELETE"] };
      case "bots":
        return { name: "agent_bots", pattern: "/v1/agent/bots", methods: ["GET", "POST", "DELETE"] };
      case "groups":
        return { name: "agent_groups", pattern: "/v1/agent/groups", methods: ["POST", "DELETE"] };
      case "sessions":
        return { name: "agent_sessions", pattern: "/v1/agent/sessions", methods: ["GET"] };
      case "send":
        return { name: "agent_send", pattern: "/v1/agent/send", methods: ["POST"] };
      case "upload":
        return { name: "agent_upload", pattern: "/v1/agent/upload", methods: ["PUT"] };
      case "stop":
        return { name: "agent_stop", pattern: "/v1/agent/stop", methods: ["POST"] };
      case "approval":
        return { name: "agent_approval", pattern: "/v1/agent/approval", methods: ["POST"] };
      case "secure-form":
        return { name: "agent_secure_form", pattern: "/v1/agent/secure-form", methods: ["POST"] };
      case "events":
        return { name: "agent_events", pattern: "/v1/agent/events", methods: ["GET"] };
      case "push":
        return { name: "agent_push", pattern: "/v1/agent/push", methods: ["PUT", "DELETE"] };
      default:
        return null;
    }
  }

  if (rest[0] === "tasks") {
    if (rest.length === 2) return { name: "task", pattern: "/v1/tasks/:id", methods: ["PATCH", "DELETE"], id: rest[1] };
    if (rest.length === 3 && rest[2] === "run") {
      return { name: "task_run", pattern: "/v1/tasks/:id/run", methods: ["POST"], id: rest[1] };
    }
    if (rest.length === 3 && rest[2] === "runs") {
      return { name: "task_runs", pattern: "/v1/tasks/:id/runs", methods: ["GET"], id: rest[1] };
    }
    if (rest.length === 6 && rest[2] === "runs" && rest[4] === "shots") {
      return {
        name: "task_shot",
        pattern: "/v1/tasks/:id/runs/:runId/shots/:n",
        methods: ["GET"],
        id: rest[1],
        runId: rest[3],
        shot: rest[5],
      };
    }
    return null;
  }

  if (rest[0] !== "c" || rest.length !== 3) return null;
  const collection = rest[1] as HostCollection;
  if (!HOST_COLLECTIONS.includes(collection)) return null;
  if (rest[2] === "index") {
    return { name: "index", pattern: "/v1/c/:collection/index", methods: ["GET"], collection };
  }
  return {
    name: "get",
    pattern: "/v1/c/:collection/:id",
    methods: ["GET", "PUT", "DELETE"],
    collection,
    id: rest[2],
  };
}

function readBody(req: IncomingMessage, maxBytes: number = HOST_MAX_BODY_BYTES): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        reject(new HostError(413, "demasiado_grande", "El cuerpo de la petición supera el tamaño máximo."));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks).toString("utf8"));
      }
    });
    req.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

function parseJsonBody(text: string): unknown {
  if (text.trim() === "") throw new HostError(400, "json", "Falta el cuerpo JSON de la petición.");
  try {
    return JSON.parse(text);
  } catch {
    throw new HostError(400, "json", "El cuerpo de la petición no es JSON válido.");
  }
}

/** ¿La petición llega desde este mismo equipo? El token interno no vale de ninguna otra parte. */
function isLoopback(req: IncomingMessage): boolean {
  const ip = req.socket.remoteAddress ?? "";
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

function authenticate(deps: ServerDeps, req: IncomingMessage): DeviceRecord {
  const header = req.headers.authorization;
  const token = typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) throw new HostError(401, "no_autorizado", AUTH_MESSAGE);
  if (timingSafeEqual(sha256(token), sha256(deps.internalToken))) {
    if (!isLoopback(req)) throw new HostError(401, "no_autorizado", AUTH_MESSAGE);
    return BRAIN_DEVICE;
  }
  const device = deps.devices.find(token);
  if (!device) throw new HostError(401, "no_autorizado", AUTH_MESSAGE);
  const now = Date.now();
  if (device.id !== BRAIN_DEVICE_ID && now - device.lastSeenAt >= TOUCH_INTERVAL_MS) {
    deps.devices.touch(device.id, now).catch((err) => logError(`No se pudo actualizar la última conexión (${describeError(err)}).`));
  }
  return device;
}

/** Id de la ruta /v1/tasks/:id (404 si no tiene formato de id). */
function taskRouteId(route: Route): string {
  const id = route.id ?? "";
  if (!ID_PATTERN.test(id)) throw new BrainError("not_found", 404, "No encontré esa tarea.");
  return id;
}

function parsePairBody(raw: unknown): { code: string; deviceName: string } {
  if (!isRecord(raw) || typeof raw.code !== "string" || raw.code.length < 1 || raw.code.length > 64) {
    throw new HostError(400, "json", "Falta el código de emparejamiento.");
  }
  let deviceName = DEFAULT_DEVICE_NAME;
  if (typeof raw.deviceName === "string" && raw.deviceName.trim() !== "") {
    deviceName = raw.deviceName.trim().slice(0, 80);
  }
  return { code: raw.code, deviceName };
}

function parseDeleteBody(raw: unknown): number {
  if (!isRecord(raw) || typeof raw.deletedAt !== "number" || !Number.isFinite(raw.deletedAt)) {
    throw new HostError(400, "registro_no_valido", "deletedAt debe ser un número (milisegundos).");
  }
  return raw.deletedAt;
}

// ---- Validación de los cuerpos del cerebro (los tipos; los límites de texto son del cerebro) ----

function badRequest(message: string): HostError {
  return new HostError(400, "bad_request", message);
}

/** ?limit=N&before=<cursor>; sin `limit`, la lista entera. */
function sessionPageOf(url: URL): SessionPageRequest | undefined {
  const limit = url.searchParams.get("limit");
  if (limit === null) return undefined;
  if (!/^\d{1,3}$/.test(limit) || Number(limit) < 1 || Number(limit) > SESSIONS_PAGE_MAX) {
    throw badRequest(`«limit» debe ir de 1 a ${SESSIONS_PAGE_MAX}.`);
  }
  const cursor = url.searchParams.get("before");
  const before = cursor === null ? undefined : parseCursor(cursor);
  if (before === null) throw badRequest("«before» no es válido.");
  return { limit: Number(limit), before };
}

function optString(o: Record<string, unknown>, key: string, max: number): string | undefined {
  const v = o[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || v.length > max) throw badRequest(`«${key}» no es válido.`);
  return v;
}

function reqString(o: Record<string, unknown>, key: string, max: number): string {
  const v = optString(o, key, max);
  if (v === undefined || v === "") throw badRequest(`Falta «${key}».`);
  return v;
}

function optBool(o: Record<string, unknown>, key: string): boolean | undefined {
  const v = o[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "boolean") throw badRequest(`«${key}» debe ser sí o no.`);
  return v;
}

function reqId(o: Record<string, unknown>, key: string): string {
  const v = o[key];
  if (typeof v !== "string" || !ID_PATTERN.test(v)) throw badRequest(`«${key}» no es válido.`);
  return v;
}

/** BrainSettingsPatch: solo las claves conocidas y con su tipo; lo demás se descarta. */
function parseSettingsPatch(raw: unknown): BrainSettingsPatch {
  if (!isRecord(raw)) throw badRequest("El cuerpo debe ser un objeto JSON.");
  const out: BrainSettingsPatch = {};
  if (Array.isArray(raw.quotaBackups) && raw.quotaBackups.length <= 16 && raw.quotaBackups.every(v => typeof v === "string"))
    out.quotaBackups = raw.quotaBackups;
  const access = optString(raw, "stepAccess", 16);
  if (access !== undefined) out.stepAccess = access;
  const routing = optString(raw, "providerRouting", 16);
  if (routing !== undefined) out.providerRouting = routing;
  const autoModel = optBool(raw, "autoModel");
  if (autoModel !== undefined) out.autoModel = autoModel;
  const subagents = optBool(raw, "subagents");
  if (subagents !== undefined) out.subagents = subagents;
  if (typeof raw.subagentsMax === "number") out.subagentsMax = raw.subagentsMax;
  const provider = optString(raw, "provider", 64);
  if (provider !== undefined) out.provider = provider;
  const effort = optString(raw, "effort", 32);
  if (effort !== undefined) out.effort = effort;
  const handsApprovalHost = optString(raw, "handsApprovalHost", 64);
  if (handsApprovalHost !== undefined) out.handsApprovalHost = handsApprovalHost;
  const memory = optBool(raw, "memory");
  if (memory !== undefined) out.memory = memory;
  const saveHistory = optBool(raw, "saveHistory");
  if (saveHistory !== undefined) out.saveHistory = saveHistory;
  const webSearch = optBool(raw, "webSearch");
  if (webSearch !== undefined) out.webSearch = webSearch;
  const handsTools = optBool(raw, "handsTools");
  if (handsTools !== undefined) out.handsTools = handsTools;
  const requireApproval = optBool(raw, "requireApproval");
  if (requireApproval !== undefined) out.requireApproval = requireApproval;

  if (raw.providers !== undefined && raw.providers !== null) {
    if (!isRecord(raw.providers)) throw badRequest("«providers» debe ser un objeto.");
    const entries = Object.entries(raw.providers);
    if (entries.length > 32) throw badRequest("Demasiados proveedores.");
    const providers: NonNullable<BrainSettingsPatch["providers"]> = {};
    for (const [id, cfg] of entries) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw badRequest("Id de proveedor no válido.");
      if (!isRecord(cfg)) throw badRequest(`La configuración de «${id}» debe ser un objeto.`);
      const entry: (typeof providers)[string] = {};
      const model = optString(cfg, "model", 200);
      if (model !== undefined) entry.model = model;
      const subagentModel = optString(cfg, "subagentModel", 200);
      if (subagentModel !== undefined) entry.subagentModel = subagentModel;
      const baseUrl = optString(cfg, "baseUrl", 500);
      if (baseUrl !== undefined) entry.baseUrl = baseUrl;
      const vision = optBool(cfg, "vision");
      if (vision !== undefined) entry.vision = vision;
      providers[id] = entry;
    }
    out.providers = providers;
  }
  return out;
}

/** BrainCredentials. Nunca se registran sus valores. */
function parseCredentials(raw: unknown): BrainCredentials {
  if (!isRecord(raw)) throw badRequest("El cuerpo debe ser un objeto JSON.");
  const provider = reqString(raw, "provider", 64);
  if (provider === "chatgpt") {
    const c = raw.chatgpt;
    if (!isRecord(c)) throw badRequest("Falta «chatgpt».");
    if (typeof c.expiresAt !== "number" || !Number.isFinite(c.expiresAt)) {
      throw badRequest("«expiresAt» debe ser un número.");
    }
    const account = optString(c, "account", 320);
    return {
      provider: "chatgpt",
      chatgpt: {
        clientId: reqString(c, "clientId", 200),
        accessToken: reqString(c, "accessToken", 20_000),
        refreshToken: reqString(c, "refreshToken", 20_000),
        expiresAt: c.expiresAt,
        scope: reqString(c, "scope", 500),
        ...(account !== undefined ? { account } : {}),
      },
    };
  }
  return { provider, apiKey: reqString(raw, "apiKey", 1000), baseUrl: optString(raw, "baseUrl", 500) };
}

function parseSendRequest(raw: unknown): AgentSendRequest {
  if (!isRecord(raw)) throw badRequest("El cuerpo debe ser un objeto JSON.");
  let sessionId: string | null | undefined;
  if (raw.sessionId === undefined || raw.sessionId === null) sessionId = raw.sessionId;
  else sessionId = reqId(raw, "sessionId");
  if (typeof raw.text !== "string") throw badRequest("Falta «text».");
  const out: AgentSendRequest = { sessionId, text: raw.text };
  if (raw.voiceCall === true) out.voiceCall = true;
  if (raw.attachments !== undefined && raw.attachments !== null) {
    if (!Array.isArray(raw.attachments) || raw.attachments.length > ATTACHMENTS_MAX_COUNT) {
      throw badRequest(`«attachments» debe ser una lista de como mucho ${ATTACHMENTS_MAX_COUNT} archivos.`);
    }
    out.attachments = raw.attachments.map((a: unknown) => {
      if (!isRecord(a) || typeof a.path !== "string" || a.path === "" || a.path.length > 4096) {
        throw badRequest("Cada adjunto necesita «path».");
      }
      return typeof a.mime === "string" && a.mime.length <= 200 ? { path: a.path, mime: a.mime } : { path: a.path };
    });
  }
  return out;
}

function sendJson(req: IncomingMessage, res: ServerResponse, status: number, body: unknown): void {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  };
  if (status === 413) headers.Connection = "close";
  res.writeHead(status, headers);
  res.end(JSON.stringify(body), () => {
    if (status === 413) req.destroy();
  });
}

/** Conexión TCP a 127.0.0.1:<port>; rechaza si no conecta en `timeoutMs`. */
function connectLocal(port: number, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const sock = connect({ host: "127.0.0.1", port });
    const fail = (): void => {
      clearTimeout(timer);
      sock.destroy();
      reject(new Error("No se pudo conectar con el servidor VNC local."));
    };
    const timer = setTimeout(fail, timeoutMs);
    sock.once("error", fail);
    sock.once("connect", () => {
      clearTimeout(timer);
      sock.off("error", fail);
      resolve(sock);
    });
  });
}

function vncUnavailableMessage(port: number): string {
  return `No hay un servidor VNC en el portátil (puerto ${port}). Instala y arranca x11vnc.`;
}

/** Estado del escritorio remoto: pantalla activada y servidor VNC escuchando en 127.0.0.1:<vncPort>. */
export async function vncInfo(paths: HostPaths): Promise<VncInfo> {
  const port = readVncPort(paths);
  if (!readScreenSettings(paths).enabled) return { available: false, port, reason: SCREEN_OFF_MESSAGE };
  try {
    const probe = await connectLocal(port, VNC_CONNECT_TIMEOUT_MS);
    probe.destroy();
    return { available: true, port };
  } catch {
    return { available: false, port, reason: vncUnavailableMessage(port) };
  }
}

/** Respuesta HTTP en bruto, antes de cambiar de protocolo: JSON como el resto de errores, y se cierra. */
function rawReply(socket: Duplex, status: number, body: { error: string; message: string }): void {
  const text = JSON.stringify(body);
  const head =
    `HTTP/1.1 ${status} ${STATUS_CODES[status] ?? "Error"}\r\n` +
    "Content-Type: application/json; charset=utf-8\r\n" +
    "Cache-Control: no-store\r\n" +
    "Connection: close\r\n" +
    `Content-Length: ${Buffer.byteLength(text)}\r\n\r\n`;
  socket.end(head + text, () => socket.destroy());
}

export function startServer(deps: ServerDeps): Promise<Server> {
  const limiter = new PairLimiter();
  const pairQueue = new SerialQueue();
  const thumbs = deps.thumbs ?? new Thumbnailer();
  const streams = deps.streams ?? new ScreenStreamer(deps.screen);
  const { ctx } = deps;
  /** Túneles VNC abiertos (o reservados mientras conectan). */
  let vncTunnels = 0;

  async function pairRoute(req: IncomingMessage): Promise<PairResponse> {
    const ip = req.socket.remoteAddress ?? "desconocida";
    if (limiter.blocked(ip, Date.now())) {
      throw new HostError(429, "demasiados_intentos", "Demasiados intentos fallidos. Espera unos minutos y vuelve a intentarlo.");
    }
    const body = parsePairBody(parseJsonBody(await readBody(req)));

    const result = await pairQueue.run(async () => {
      if (!checkPairCode(ctx.paths, body.code)) return undefined;
      await consumePairCode(ctx.paths);
      const created = createDevice(body.deviceName);
      await deps.devices.add(created.device);
      return created;
    });

    if (!result) {
      limiter.failed(ip, Date.now());
      log(`Intento de emparejamiento incorrecto desde ${ip}.`);
      throw new HostError(403, "codigo_no_valido", PAIR_FAILED_MESSAGE);
    }
    limiter.reset(ip);
    log(`Dispositivo emparejado: ${result.device.id}.`);
    return {
      token: result.token,
      deviceId: result.device.id,
      hostId: ctx.config.hostId,
      hostName: ctx.config.hostName,
    };
  }

  async function dispatch(route: Route, req: IncomingMessage, res: ServerResponse, url: URL): Promise<unknown> {
    switch (route.name) {
      case "ping":
        return {
          app: "lemo-host",
          protocol: HOST_PROTOCOL_VERSION,
          version: HOST_VERSION,
          hostId: ctx.config.hostId,
          hostName: ctx.config.hostName,
        };
      case "pair":
        return pairRoute(req);
      case "whoami": {
        const d = authenticate(deps, req);
        const out: WhoAmIResponse = {
          deviceId: d.id,
          deviceName: d.name,
          hostId: ctx.config.hostId,
          hostName: ctx.config.hostName,
        };
        return out;
      }
      case "unpair": {
        const d = authenticate(deps, req);
        if (d.id === BRAIN_DEVICE_ID) throw new HostError(403, "no_permitido", "El cerebro no se puede desemparejar.");
        await deps.devices.remove(d.id);
        await deps.push.unregister(d.id);
        log(`Dispositivo desemparejado: ${d.id}.`);
        return { ok: true };
      }
      case "tools_info":
        authenticate(deps, req);
        return toolsInfo(ctx.paths, ctx.config.hostName);
      case "tools_fs": {
        authenticate(deps, req);
        const workspace = requireToolsEnabled(ctx.paths);
        const body = parseJsonBody(await readBody(req)) as FsRequest;
        const version = req.headers["x-lemo-fs-version"];
        const fsCtx = fsContextFor(ctx.paths, workspace);
        const out = typeof version === "string" && /^(?:new|[a-f0-9]{64})$/.test(version)
          ? await checkedFs(body,fsCtx,version === "new" ? undefined : version)
          : await runFs(body,fsCtx);
        log(`Archivos: ${out.op} ${out.path}`);
        return out;
      }
      case "tools_exec": {
        authenticate(deps, req);
        const workspace = requireToolsEnabled(ctx.paths);
        const body = parseJsonBody(await readBody(req)) as ExecRequest;
        // Si el cliente cierra la conexión antes de la respuesta, se mata el proceso.
        const ac = new AbortController();
        const onClose = (): void => {
          if (!res.writableFinished) ac.abort();
        };
        res.on("close", onClose);
        let out: ExecResponse;
        try {
          out = await runExec(body, execContextFor(workspace, ac.signal));
        } finally {
          res.off("close", onClose);
        }
        const cmd = String(body.command).slice(0, 200).replace(/\s+/g, " ");
        log(`Comando «${cmd}»: código ${out.exitCode ?? "ninguno"}, ${out.durationMs} ms.`);
        return out;
      }
      case "screen_info":
        authenticate(deps, req);
        return deps.screen.info();
      case "screen_action": {
        authenticate(deps, req);
        // Desactivada → 403 antes de leer el cuerpo.
        deps.screen.assertEnabled();
        const body = parseActionBody(parseJsonBody(await readBody(req)));
        const out = await deps.screen.action(body.name, body.input, { fast: body.fast, mark: body.mark });
        // Solo el nombre de la acción: nunca el texto escrito ni las coordenadas.
        log(`Pantalla: ${String(body.name).slice(0, 40)}.`);
        return out;
      }
      case "screen_batch": {
        authenticate(deps, req);
        deps.screen.assertEnabled();
        return deps.screen.batch(parseBatchBody(parseJsonBody(await readBody(req))));
      }
      case "browser_action": {
        authenticate(deps, req);
        // Desactivado → 403 antes de leer el cuerpo.
        deps.browser.assertEnabled();
        const body = parseBrowserRequest(parseJsonBody(await readBody(req)));
        const out = await deps.browser.action(body);
        // Solo la acción: nunca las URLs, los textos escritos ni el contenido de la página.
        log(`Navegador: ${body.action}.`);
        return out;
      }
      case "vnc_info":
        authenticate(deps, req);
        return vncInfo(ctx.paths);
      case "addresses": {
        authenticate(deps, req);
        const out: AddressesResponse = { addresses: lanAddresses(), port: ctx.port };
        return out;
      }
      case "pair_new": {
        const d = authenticate(deps, req);
        const code = generatePairCode();
        const expiresAt = await savePairCode(ctx.paths, code);
        const out: PairCodeResponse = {
          code: formatPairCode(code),
          expiresAt,
          expiresInMs: Math.max(0, expiresAt - Date.now()),
          addresses: lanAddresses(),
          port: ctx.port,
          hostName: ctx.config.hostName,
          fingerprint256: ctx.fingerprint,
        };
        log(`pair/new by ${d.name}`);
        return out;
      }
      case "brain_status":
        authenticate(deps, req);
        return deps.brain.status();
      case "brain_models":
      case "brain_selection": {
        authenticate(deps, req);
        const raw = parseJsonBody(await readBody(req, BRAIN_MAX_BODY_BYTES));
        return route.name === "brain_models" ? deps.brain.models(raw) : deps.brain.select(raw);
      }
      case "brain_settings": {
        authenticate(deps, req);
        const patch = parseSettingsPatch(parseJsonBody(await readBody(req, BRAIN_MAX_BODY_BYTES)));
        return deps.brain.putSettings(patch);
      }
      case "brain_disconnect": {
        authenticate(deps, req);
        const raw = parseJsonBody(await readBody(req, BRAIN_MAX_BODY_BYTES));
        if (!isRecord(raw)) throw badRequest("Falta el proveedor.");
        return deps.brain.deleteCredentials(reqId(raw, "provider"));
      }
      case "brain_credentials": {
        authenticate(deps, req);
        if (req.method === "DELETE") return deps.brain.deleteCredentials();
        const creds = parseCredentials(parseJsonBody(await readBody(req, BRAIN_MAX_BODY_BYTES)));
        return deps.brain.putCredentials(creds);
      }
      case "brain_mcp": {
        const d = authenticate(deps, req);
        if (req.method === "GET") return deps.brain.mcpStatus();
        const body = parseJsonBody(await readBody(req, BRAIN_MAX_BODY_BYTES));
        // Solo el dispositivo: nunca URLs, cabeceras ni sesiones.
        log(`Servicios conectados del cerebro cambiados por ${d.name}.`);
        if (req.method === "DELETE") return deps.brain.deleteMcp(isRecord(body) ? body.id : undefined);
        return deps.brain.putMcp(body);
      }
      case "agent_sessions":
        authenticate(deps, req);
        return deps.brain.sessions(sessionPageOf(url));
      case "agent_session_files": {
        authenticate(deps, req);
        const id = route.id ?? "";
        if (threadOf(id) === id) return { items: (await deps.brain.threadPage(id)).files } satisfies AgentSessionFilesResponse;
        if (!deps.storage.sessions.get(id)) throw new HostError(404, "no_encontrado", "No existe esa conversación en el host.");
        const out: AgentSessionFilesResponse = { items: await deps.storage.sharedFiles.list(id) };
        return out;
      }
      case "agent_main": {
        const d = authenticate(deps, req);
        const day = url.searchParams.get(req.method === "DELETE" ? "day" : "before") ?? undefined;
        if (day !== undefined && !isDay(day)) throw badRequest("La fecha debe ser AAAAMMDD.");
        const thread = url.searchParams.get("thread") ?? MAIN_ID;
        if (threadOf(thread) !== thread) throw badRequest("Esa conversación no se guarda por días.");
        if (req.method === "GET") return deps.brain.threadPage(thread, day);
        if (day === undefined) throw badRequest("Falta «day».");
        await deps.brain.threadDelete(thread, day);
        log(`Un día de una conversación borrado por ${d.name}.`);
        return { ok: true };
      }
      case "agent_bots": {
        const d = authenticate(deps, req);
        if (req.method === "GET") return deps.brain.bots();
        if (req.method === "DELETE") {
          await deps.brain.deleteBot(url.searchParams.get("id") ?? "");
          log(`Bot borrado por ${d.name}.`);
          return { ok: true };
        }
        const bot = await deps.brain.saveBot(parseJsonBody(await readBody(req, BRAIN_MAX_BODY_BYTES)));
        log(`Bot guardado por ${d.name}.`);
        return bot;
      }
      case "agent_groups": {
        const d = authenticate(deps, req);
        if (req.method === "DELETE") {
          await deps.brain.deleteGroup(url.searchParams.get("id") ?? "");
          log(`Grupo borrado por ${d.name}.`);
          return { ok: true };
        }
        const group = await deps.brain.saveGroup(parseJsonBody(await readBody(req, BRAIN_MAX_BODY_BYTES)));
        log(`Grupo guardado por ${d.name}.`);
        return group;
      }
      case "agent_search": {
        authenticate(deps, req);
        const raw = parseJsonBody(await readBody(req, BRAIN_MAX_BODY_BYTES));
        if (!isRecord(raw)) throw badRequest("El cuerpo debe ser un objeto JSON.");
        // La consulta no se registra.
        const query = reqString(raw, "query", SEARCH_QUERY_MAX);
        const out: AgentSearchResponse = { items: searchSessions(deps.brain.searchable(), query) };
        return out;
      }
      case "agent_send": {
        const d = authenticate(deps, req);
        const body = parseSendRequest(parseJsonBody(await readBody(req, BRAIN_MAX_BODY_BYTES)));
        const out = await deps.brain.send(body);
        deps.push.expectReply(out.sessionId, d.id, { clientId: body.clientId, queued: out.queued, voiceCall: body.voiceCall });
        // Solo el nombre del dispositivo: nunca el texto del mensaje.
        log(`Mensaje al cerebro de ${d.name}.`);
        return out;
      }
      case "agent_stop": {
        const d = authenticate(deps, req);
        const raw = parseJsonBody(await readBody(req, BRAIN_MAX_BODY_BYTES));
        if (!isRecord(raw)) throw badRequest("El cuerpo debe ser un objeto JSON.");
        const sessionId = reqId(raw, "sessionId");
        // Antes de parar: el final «detenido» no se avisa a quien pulsó Detener.
        deps.push.forget(sessionId, d.id);
        deps.brain.stop(sessionId);
        return { ok: true };
      }
      case "agent_push": {
        const d = authenticate(deps, req);
        if (req.method === "DELETE") {
          await deps.push.unregister(d.id);
          return { ok: true };
        }
        // Nunca se registran el token ni la clave.
        return deps.push.register(d.id, parseJsonBody(await readBody(req, BRAIN_MAX_BODY_BYTES)));
      }
      case "agent_push_ack": {
        const d = authenticate(deps, req);
        deps.push.ack(d.id, parseJsonBody(await readBody(req, BRAIN_MAX_BODY_BYTES)));
        return { ok: true };
      }
      case "agent_phone_status": {
        authenticate(deps, req);
        deps.brain.phoneStatus(parseJsonBody(await readBody(req, BRAIN_MAX_BODY_BYTES)));
        return { ok: true };
      }
      case "agent_phone_result": {
        authenticate(deps, req);
        // Nunca se registra el contenido: puede llevar texto de la pantalla del teléfono y su captura.
        if (!deps.brain.phoneResult(parseJsonBody(await readBody(req, PHONE_RESULT_MAX_BYTES)))) {
          throw new HostError(404, "not_found", "Esa acción del teléfono ya no espera respuesta.");
        }
        return { ok: true };
      }
      case "agent_phone_adb": {
        authenticate(deps, req);
        // Nunca se registra el código de vinculación.
        if (req.method === "GET") return deps.brain.phoneAdb(undefined);
        return deps.brain.phoneAdb(parseJsonBody(await readBody(req, BRAIN_MAX_BODY_BYTES)));
      }
      case "agent_pc_status": {
        authenticate(deps, req);
        deps.brain.pcStatus(parseJsonBody(await readBody(req, BRAIN_MAX_BODY_BYTES)));
        return { ok: true };
      }
      case "agent_secure_form": {
        authenticate(deps, req);
        // Nunca se registra el contenido: son los datos que el usuario escribió en el formulario.
        if (!deps.brain.secureFormSubmit(parseJsonBody(await readBody(req, BRAIN_MAX_BODY_BYTES)))) {
          throw new HostError(404, "not_found", "Ese formulario ya no está pendiente.");
        }
        return { ok: true };
      }
      case "agent_phone_secret": {
        authenticate(deps, req);
        const secret = deps.brain.phoneSecret(parseJsonBody(await readBody(req, BRAIN_MAX_BODY_BYTES)));
        if (!secret) throw new HostError(404, "not_found", "Ese dato ya no está disponible.");
        return secret;
      }
      case "agent_pc_result": {
        authenticate(deps, req);
        // Nunca se registra el contenido: es la respuesta del Lemo del PC y su captura.
        if (!deps.brain.pcResult(parseJsonBody(await readBody(req, PC_RESULT_MAX_BYTES)))) {
          throw new HostError(404, "not_found", "Ese encargo del PC ya no espera respuesta.");
        }
        return { ok: true };
      }
      case "agent_pc_approval": {
        authenticate(deps, req);
        const raw = parseJsonBody(await readBody(req, BRAIN_MAX_BODY_BYTES));
        // Si el PC cierra la petición (lo respondieron allí), el permiso se retira del portátil y el móvil.
        const ac = new AbortController();
        const onClose = (): void => {
          if (!res.writableFinished) ac.abort();
        };
        res.on("close", onClose);
        try {
          return await deps.brain.pcApproval(raw, ac.signal);
        } finally {
          res.off("close", onClose);
        }
      }
      case "agent_approval": {
        authenticate(deps, req);
        const raw = parseJsonBody(await readBody(req, BRAIN_MAX_BODY_BYTES));
        if (!isRecord(raw)) throw badRequest("El cuerpo debe ser un objeto JSON.");
        const id = reqId(raw, "id");
        const allow = optBool(raw, "allow");
        if (allow === undefined) throw badRequest("Falta «allow».");
        const choice = raw.choice;
        if (choice !== undefined && (typeof choice !== "number" || !Number.isInteger(choice))) throw badRequest("Opción inválida.");
        if (!deps.brain.approve(id, allow, choice)) {
          throw new HostError(404, "not_found", "Ese permiso ya no está pendiente.");
        }
        return { ok: true };
      }

      case "tasks":
        authenticate(deps, req);
        if (req.method === "POST") {
          const raw = parseJsonBody(await readBody(req, BRAIN_MAX_BODY_BYTES));
          if (!isRecord(raw)) throw badRequest("El cuerpo debe ser un objeto JSON.");
          return deps.brain.tasksCreate(raw);
        }
        return deps.brain.tasksList();
      case "task": {
        authenticate(deps, req);
        const id = taskRouteId(route);
        if (req.method === "DELETE") {
          await deps.brain.tasksDelete(id);
          return { ok: true };
        }
        const raw = parseJsonBody(await readBody(req, BRAIN_MAX_BODY_BYTES));
        if (!isRecord(raw)) throw badRequest("El cuerpo debe ser un objeto JSON.");
        return deps.brain.tasksUpdate(id, raw);
      }
      case "task_run":
        authenticate(deps, req);
        return deps.brain.tasksRun(taskRouteId(route));
      case "task_runs":
        authenticate(deps, req);
        return deps.brain.tasksRuns(taskRouteId(route));
    }

    // Rutas de colecciones.
    const coll: RecordCollection = deps.storage.collection(route.collection as HostCollection);
    authenticate(deps, req);
    const id = route.id ?? "";
    if (route.name === "index") return { entries: coll.index(Date.now()) };

    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      throw new HostError(400, "registro_no_valido", "El id no es válido (solo letras, números, guion y guion bajo; máximo 64 caracteres).");
    }
    const thread = route.collection === "sessions" && threadOf(id) === id;
    // Lo que manda o borra el PC de un hilo sin fin o de los bots: las apps que lo tengan abierto se ponen al día.
    const tellApps = (outcome: PutOutcome): PutOutcome => {
      if (!outcome.applied) return outcome;
      if (route.collection === "sessions" && isSegment(id)) deps.brain.threadChanged(segmentOf(id)!.thread);
      if (route.collection === "bots" || route.collection === "groups") deps.brain.botsChanged();
      return outcome;
    };
    switch (req.method) {
      case "GET": {
        const rec = thread ? deps.brain.threadSession(id) : coll.get(id);
        if (!rec) throw new HostError(404, "no_encontrado", "No existe ese registro en el host.");
        return rec;
      }
      case "PUT":
        return tellApps(await coll.put(parseJsonBody(await readBody(req)), id));
      case "DELETE": {
        const deletedAt = parseDeleteBody(parseJsonBody(await readBody(req)));
        if (!thread) return tellApps(await coll.remove(id, deletedAt));
        // Las apps anteriores la borran como a cualquier otra: entera.
        await deps.brain.threadDelete(id);
        return { applied: true, current: { id, deletedAt } } satisfies PutOutcome;
      }
      default:
        throw new HostError(405, "metodo_no_permitido", "Método no permitido para esta ruta.");
    }
  }

  /** Miniatura de una imagen o de un vídeo, con los permisos y las reglas de ruta de la descarga. */
  async function handleThumb(deps: ServerDeps, req: IncomingMessage, res: ServerResponse, url: URL): Promise<number> {
    const abs = await transferPath(deps, req, url);
    const width = Number(url.searchParams.get("w") ?? "480");
    if (!Number.isInteger(width) || width < 1) throw new ToolError("bad_request", "«w» debe ser un número de píxeles.");
    const thumb = await thumbs.thumb(abs, width);
    res.writeHead(200, {
      "Content-Type": thumb.mime,
      "Content-Length": String(thumb.bytes.length),
      "Cache-Control": "private, no-cache",
      ...(thumb.duration !== undefined ? { "X-Lemo-Duration": String(thumb.duration) } : {}),
    });
    res.end(thumb.bytes);
    return 200;
  }

  /** Ruta que este dispositivo puede leer (descarga y miniatura): autentica y aplica los permisos. */
  async function transferPath(deps: ServerDeps, req: IncomingMessage, url: URL): Promise<string> {
    authenticate(deps, req);
    const raw = url.searchParams.get("path");
    if (!raw) throw new ToolError("bad_request", "Falta el parámetro «path».");
    let abs: string;
    if (readToolsEnabled(deps.ctx.paths)) {
      const workspace = requireToolsEnabled(deps.ctx.paths);
      abs = resolveForTransfer(raw, { workspace, home: homedir(), flavor: hostFlavor() });
    } else {
      // Sin herramientas, solo lo que Lemo guardó: descargas del navegador e imágenes del chat.
      abs = resolveForTransfer(raw, { workspace: browserDownloadDir(), home: homedir(), flavor: hostFlavor() });
      const real = (await insideBrowserDownloads(abs)) ?? (await deps.storage.images.owned(abs));
      if (!real) {
        throw new ToolError(
          "tools_disabled",
          "Las herramientas están desactivadas en este host. Un administrador debe ejecutar «lemo-host tools on».",
        );
      }
      abs = real;
    }
    return abs;
  }

  /** Descarga en streaming: bytes crudos. Los errores anteriores a la cabecera salen como JSON. */
  async function handleDownload(deps: ServerDeps, req: IncomingMessage, res: ServerResponse, url: URL): Promise<number> {
    const abs = await transferPath(deps, req, url);
    const { size, stream } = await openForDownload(abs);
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(size),
      "X-Lemo-Path": encodeURIComponent(abs),
      "Cache-Control": "no-store",
    });
    log(`Descarga: ${abs} (${size} bytes).`);
    await pipeline(stream, res).catch(() => undefined);
    return 200;
  }

  /** Captura JPEG de una ejecución de tarea (bytes crudos; la URL cambia con cada captura, así que es inmutable). */
  async function handleTaskShot(deps: ServerDeps, req: IncomingMessage, res: ServerResponse, route: Route): Promise<number> {
    authenticate(deps, req);
    const id = taskRouteId(route);
    const runId = route.runId ?? "";
    const n = route.shot ?? "";
    if (!ID_PATTERN.test(runId) || !/^\d{1,4}$/.test(n)) {
      throw new BrainError("not_found", 404, "No encontré esa captura.");
    }
    const bytes = await deps.brain.tasksShot(id, runId, Number(n));
    res.writeHead(200, {
      "Content-Type": "image/jpeg",
      "Content-Length": String(bytes.length),
      "Cache-Control": "private, max-age=86400",
    });
    res.end(bytes);
    return 200;
  }

  /**
   * Ruta real del archivo si está dentro de la carpeta de descargas del navegador (sigue enlaces
   * simbólicos en ambos lados); undefined si no, o si no existe.
   */
  async function insideBrowserDownloads(abs: string): Promise<string | undefined> {
    try {
      const real = await realpath(abs);
      const base = await realpath(browserDownloadDir());
      return isInside(real, base, hostFlavor()) ? real : undefined;
    } catch {
      return undefined;
    }
  }

  /** Subida en streaming: cuerpo crudo con Content-Length; no pasa por el lector JSON. */
  async function handleUpload(deps: ServerDeps, req: IncomingMessage, url: URL): Promise<unknown> {
    authenticate(deps, req);
    const workspace = requireToolsEnabled(deps.ctx.paths);
    const raw = url.searchParams.get("path");
    if (!raw) throw new ToolError("bad_request", "Falta el parámetro «path».");
    const ow = url.searchParams.get("overwrite");
    if (ow !== null && ow !== "0" && ow !== "1") {
      throw new ToolError("bad_request", "«overwrite» debe ser 0 o 1.");
    }
    const lenHeader = req.headers["content-length"];
    if (lenHeader === undefined) throw new HostError(411, "longitud_requerida", "Falta la cabecera Content-Length.");
    if (!/^\d+$/.test(lenHeader)) throw new HostError(400, "bad_request", "Content-Length no es válido.");
    const length = Number(lenHeader);
    if (!Number.isSafeInteger(length)) throw new HostError(400, "bad_request", "Content-Length no es válido.");
    if (length > TRANSFER_MAX_BYTES) {
      throw new HostError(413, "demasiado_grande", "El archivo supera el tamaño máximo de subida.");
    }
    const abs = resolveForTransfer(raw, { workspace, home: homedir(), flavor: hostFlavor() });
    const result = await streamToFile(abs, req, length, ow === "1", hostFlavor());
    log(`Subida: ${abs} (${result.size} bytes).`);
    return { op: "write", path: abs, size: result.size, created: result.created };
  }

  /**
   * Adjunto del chat del móvil: lo guarda en la carpeta de recibidos con un nombre libre. No depende
   * de que las herramientas de archivos estén activas (solo escribe en esa carpeta).
   */
  async function handleAgentUpload(deps: ServerDeps, req: IncomingMessage, url: URL): Promise<AgentUploadResponse> {
    const d = authenticate(deps, req);
    const rawName = url.searchParams.get("name");
    if (!rawName) throw new ToolError("bad_request", "Falta el parámetro «name».");
    const lenHeader = req.headers["content-length"];
    if (lenHeader === undefined) throw new HostError(411, "longitud_requerida", "Falta la cabecera Content-Length.");
    if (!/^\d+$/.test(lenHeader)) throw new HostError(400, "bad_request", "Content-Length no es válido.");
    const length = Number(lenHeader);
    if (!Number.isSafeInteger(length) || length > ATTACHMENT_MAX_BYTES) {
      throw new HostError(413, "demasiado_grande", `El archivo supera el máximo de ${formatBytes(ATTACHMENT_MAX_BYTES)}.`);
    }
    const dir = agentInboxDir();
    await mkdir(dir, { recursive: true });
    const name = uniqueFileName(safeFileName(rawName), (candidate) => existsSync(join(dir, candidate)));
    const abs = join(dir, name);
    const result = await streamToFile(abs, req, length, false, hostFlavor());
    log(`Adjunto recibido de ${d.name} (${result.size} bytes).`);
    return { path: abs, name, size: result.size };
  }

  /**
   * Eventos del cerebro (SSE). La respuesta no termina hasta que el cliente se va: el promise resuelve
   * al cerrarse la conexión, para que el registro de la petición dure lo que la conexión.
   */
  async function handleAgentEvents(deps: ServerDeps, req: IncomingMessage, res: ServerResponse, url: URL): Promise<number> {
    const device = authenticate(deps, req);
    const afterParam = url.searchParams.get("after");
    let after: number | undefined;
    if (afterParam !== null) {
      if (!/^\d{1,15}$/.test(afterParam)) throw badRequest("«after» debe ser un número entero mayor o igual que 0.");
      after = Number(afterParam);
    } else {
      // EventSource reenvía el último id recibido en Last-Event-ID al reconectar. Si no es válido, se ignora.
      const lastId = req.headers["last-event-id"];
      if (typeof lastId === "string" && /^\d{1,15}$/.test(lastId.trim())) after = Number(lastId.trim());
    }
    const epochParam = url.searchParams.get("epoch");
    const epoch = epochParam !== null && epochParam.length > 0 && epochParam.length <= 64 ? epochParam : undefined;

    // Sin límite de petición: el flujo dura lo que dure la conexión.
    req.setTimeout(0);
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    log(`Eventos del cerebro: abierto para ${device.name}.`);
    const pushClosed = deps.push.opened(device.id);

    return new Promise<number>((resolve) => {
      let closed = false;
      let sub: AgentSubscription | undefined;
      let timer: NodeJS.Timeout | undefined;

      const write = (chunk: string): void => {
        if (closed) return;
        const ok = res.write(chunk);
        if (!ok && res.writableLength > SSE_MAX_BUFFER_BYTES) {
          logError(`Eventos del cerebro: el cliente de ${device.name} no lee a tiempo; se corta la conexión.`);
          res.destroy();
        }
      };
      const send = (e: AgentEnvelope): void => {
        write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`);
      };
      const finish = (): void => {
        if (closed) return;
        closed = true;
        if (timer) clearInterval(timer);
        sub?.close();
        pushClosed();
        log(`Eventos del cerebro: cerrado para ${device.name}.`);
        resolve(200);
      };

      // Solo res: en Node 16+ req emite «close» al consumirse el cuerpo, no al irse el cliente.
      res.on("close", finish);
      timer = setInterval(() => write(": ping\n\n"), AGENT_SSE_PING_MS);
      write(": conectado\n\n");

      sub = deps.brain.events.subscribe(after, epoch, send);
      for (const e of sub.replay) send(e);
    });
  }

  /**
   * Pantalla en directo. Los errores anteriores a la cabecera salen como JSON; después, mientras dure,
   * se vuelve a comprobar que la pantalla siga activada y el equipo emparejado.
   */
  async function handleScreenStream(req: IncomingMessage, res: ServerResponse, url: URL): Promise<number> {
    const device = authenticate(deps, req);
    deps.screen.assertEnabled();
    const wanted = Number(url.searchParams.get("fps") ?? SCREEN_STREAM_FPS);
    if (!Number.isInteger(wanted) || wanted < 1) throw badRequest("«fps» debe ser un número entero mayor que 0.");
    let gone = false;
    res.once("close", () => (gone = true));
    const lease = await streams.open(Math.min(wanted, readScreenFps(ctx.paths)));
    if (gone) {
      lease.cancel();
      return 200;
    }
    res.writeHead(200, {
      "Content-Type": SCREEN_STREAM_CONTENT_TYPE,
      "Cache-Control": "no-store",
      "X-Lemo-Width": String(lease.width),
      "X-Lemo-Height": String(lease.height),
      "X-Lemo-Fps": String(lease.fps),
    });
    res.flushHeaders();
    const check = (): StreamEnd | null => {
      try {
        deps.screen.assertEnabled();
        if (device.id !== BRAIN_DEVICE_ID && !deps.devices.list().some((d) => d.id === device.id)) {
          return { error: "no_autorizado", message: AUTH_MESSAGE };
        }
        return null;
      } catch (err) {
        // Ante la duda (config o registro ilegibles), se corta.
        return err instanceof ScreenError
          ? { error: err.code, message: err.message }
          : { error: "interno", message: "Error interno del host." };
      }
    };
    log(`Pantalla en directo: abierta para ${device.name}.`);
    return new Promise<number>((resolve) => {
      const close = lease.start(device.id, res, check);
      res.once("close", () => {
        close();
        resolve(200);
      });
    });
  }

  /** Túnel VNC: GET /v1/vnc/tunnel con «Upgrade: lemo-vnc». Tras el 101, bytes en bruto hasta x11vnc. */
  async function handleVncUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    socket.on("error", () => socket.destroy());
    const url = new URL(req.url ?? "/", "https://lemo-host.local");
    const upgrade = typeof req.headers.upgrade === "string" ? req.headers.upgrade.trim().toLowerCase() : "";
    if (req.method !== "GET" || url.pathname.replace(/\/+$/, "") !== "/v1/vnc/tunnel" || upgrade !== VNC_UPGRADE_PROTOCOL) {
      rawReply(socket, 400, { error: "bad_request", message: "La conexión no es un túnel de escritorio remoto válido." });
      return;
    }

    let device: DeviceRecord;
    try {
      device = authenticate(deps, req);
    } catch (err) {
      if (err instanceof HostError) {
        rawReply(socket, err.status, { error: err.code, message: err.message });
      } else {
        logError(`Error interno en el túnel VNC (${describeError(err)}).`);
        rawReply(socket, 500, { error: "interno", message: "Error interno del host." });
      }
      return;
    }

    if (!readScreenSettings(ctx.paths).enabled) {
      rawReply(socket, 403, { error: "screen_disabled", message: SCREEN_OFF_MESSAGE });
      return;
    }
    if (vncTunnels >= VNC_MAX_TUNNELS) {
      rawReply(socket, 503, {
        error: "vnc_busy",
        message: `Ya hay ${VNC_MAX_TUNNELS} conexiones de escritorio remoto abiertas. Ciérrala y vuelve a intentarlo.`,
      });
      return;
    }

    // La plaza se reserva antes de esperar la conexión, para no pasar nunca del límite.
    const port = readVncPort(ctx.paths);
    vncTunnels++;
    let released = false;
    const release = (): void => {
      if (!released) {
        released = true;
        vncTunnels--;
      }
    };

    const vnc = await connectLocal(port, VNC_CONNECT_TIMEOUT_MS).catch((): null => null);
    if (!vnc) {
      release();
      rawReply(socket, 409, { error: "vnc_unavailable", message: vncUnavailableMessage(port) });
      return;
    }
    if (socket.destroyed) {
      vnc.destroy();
      release();
      return;
    }

    const tls = socket as Socket;
    const started = Date.now();
    let closed = false;
    const close = (): void => {
      if (closed) return;
      closed = true;
      release();
      socket.destroy();
      vnc.destroy();
      log(`VNC: túnel cerrado (${Math.round((Date.now() - started) / 1000)}s).`);
    };
    socket.on("error", close);
    socket.on("close", close);
    vnc.on("error", close);
    vnc.on("close", close);

    socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: lemo-vnc\r\n\r\n");
    tls.setTimeout(0);
    tls.setNoDelay(true);
    vnc.setNoDelay(true);
    if (head.length > 0) vnc.write(head);
    socket.pipe(vnc);
    vnc.pipe(socket);
    log(`VNC: túnel abierto para ${device.name}.`);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = Date.now();
    const method = req.method ?? "GET";
    let pattern = "(no encontrada)";
    let status = 500;
    try {
      const url = new URL(req.url ?? "/", "https://lemo-host.local");
      const route = resolveRoute(url.pathname);
      if (!route) throw new HostError(404, "no_encontrada", "Ruta no encontrada.");
      pattern = route.pattern;
      if (!route.methods.includes(method)) {
        throw new HostError(405, "metodo_no_permitido", "Método no permitido para esta ruta.");
      }
      if (route.name === "download") {
        status = await handleDownload(deps, req, res, url);
      } else if (route.name === "thumb") {
        status = await handleThumb(deps, req, res, url);
      } else if (route.name === "task_shot") {
        status = await handleTaskShot(deps, req, res, route);
      } else if (route.name === "upload" || route.name === "agent_upload") {
        const payload = route.name === "upload" ? await handleUpload(deps, req, url) : await handleAgentUpload(deps, req, url);
        status = 200;
        sendJson(req, res, status, payload);
      } else if (route.name === "screen_stream") {
        status = await handleScreenStream(req, res, url);
      } else if (route.name === "agent_events") {
        status = await handleAgentEvents(deps, req, res, url);
      } else {
        const payload = await dispatch(route, req, res, url);
        status = route.name === "agent_send" ? 202 : route.name === "tasks" && method === "POST" ? 201 : 200;
        sendJson(req, res, status, payload);
      }
    } catch (err) {
      if (err instanceof HostError) {
        status = err.status;
        sendJson(req, res, status, { error: err.code, message: err.message });
      } else if (err instanceof BrainError) {
        status = err.status;
        sendJson(req, res, status, { error: err.code, message: err.message });
      } else if (err instanceof ToolError) {
        status = toolErrorStatus(err.code);
        if ((pattern === "/v1/tools/upload" || pattern === "/v1/agent/upload") && !req.complete) res.setHeader("Connection", "close");
        sendJson(req, res, status, { error: err.code, message: err.message });
      } else if (err instanceof ScreenError) {
        status = screenErrorStatus(err.code);
        sendJson(req, res, status, { error: err.code, message: err.message });
      } else if (err instanceof BrowserError) {
        status = err.status;
        sendJson(req, res, status, { error: err.code, message: err.message });
      } else {
        status = 500;
        logError(`Error interno en ${method} ${pattern} (${describeError(err)}).`);
        sendJson(req, res, status, { error: "interno", message: "Error interno del host." });
      }
    } finally {
      // Los latidos del teléfono y del PC llegan cada 30 s: solo se registran si fallan.
      if ((pattern !== "/v1/agent/phone/status" && pattern !== "/v1/agent/pc/status") || status !== 200) log(`${method} ${pattern} ${status} ${Date.now() - started} ms`);
    }
  }

  const server = createServer(
    { key: ctx.tls.key, cert: ctx.tls.cert },
    (req, res) => {
      void handle(req, res);
    },
  );

  // Un comando puede tardar hasta EXEC_MAX_TIMEOUT_MS y una subida puede ser grande: sin límite de
  // petición (el de cabeceras sigue activo). Los procesos se matan al cortarse la conexión.
  server.requestTimeout = 0;

  // Sin este listener, Node cierra las peticiones con «Upgrade». Solo el túnel VNC las usa.
  server.on("upgrade", (req, socket, head) => {
    void handleVncUpgrade(req, socket, head);
  });

  return new Promise((resolve, reject) => {
    server.once("error", (err: NodeJS.ErrnoException) => {
      reject(
        err.code === "EADDRINUSE"
          ? new Error(`El puerto ${ctx.port} ya está en uso. ¿Ya hay un lemo-host en marcha?`)
          : err,
      );
    });
    server.listen(ctx.port, "0.0.0.0", () => resolve(server));
  });
}
