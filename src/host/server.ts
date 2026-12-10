// Servidor HTTPS de Lemo Host: rutas de host-protocol.ts, autenticación por token y límites.
import { createServer, type Server } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { pipeline } from "node:stream/promises";
import {
  HOST_COLLECTIONS,
  HOST_MAX_BODY_BYTES,
  HOST_PROTOCOL_VERSION,
  TRANSFER_MAX_BYTES,
  type ExecRequest,
  type ExecResponse,
  type FsRequest,
  type HostCollection,
  type PairResponse,
  type WhoAmIResponse,
} from "../shared/host-protocol";
import {
  openForDownload,
  resolveForTransfer,
  runExec,
  runFs,
  streamToFile,
  ToolError,
  toolErrorStatus,
} from "../hands-core";
import { checkPairCode, consumePairCode, createDevice, type DeviceRecord, DeviceStore } from "./pairing";
import type { HostContext } from "./setup";
import type { HostStorage, RecordCollection } from "./storage";
import { parseActionBody, ScreenController, ScreenError, screenErrorStatus } from "./screen";
import { execContextFor, fsContextFor, hostFlavor, requireToolsEnabled, toolsInfo } from "./tools";
import { describeError, HOST_VERSION, HostError, isRecord, log, logError, SerialQueue } from "./util";

const PAIR_MAX_FAILURES = 5;
const PAIR_WINDOW_MS = 10 * 60 * 1000;
const TOUCH_INTERVAL_MS = 60 * 1000;
const DEFAULT_DEVICE_NAME = "Equipo";
const AUTH_MESSAGE = "Token no válido o revocado. Vuelve a emparejar este equipo.";
const PAIR_FAILED_MESSAGE = 'El código no es válido o caducó. Genera otro con «lemo-host pair».';

export interface ServerDeps {
  ctx: HostContext;
  storage: HostStorage;
  devices: DeviceStore;
  screen: ScreenController;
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
  | "upload"
  | "screen_info"
  | "screen_action";

interface Route {
  name: RouteName;
  pattern: string;
  methods: string[];
  collection?: HostCollection;
  id?: string;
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
      default:
        return null;
    }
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

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > HOST_MAX_BODY_BYTES) {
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

function authenticate(deps: ServerDeps, req: IncomingMessage): DeviceRecord {
  const header = req.headers.authorization;
  const token = typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) throw new HostError(401, "no_autorizado", AUTH_MESSAGE);
  const device = deps.devices.find(token);
  if (!device) throw new HostError(401, "no_autorizado", AUTH_MESSAGE);
  const now = Date.now();
  if (now - device.lastSeenAt >= TOUCH_INTERVAL_MS) {
    deps.devices.touch(device.id, now).catch((err) => logError(`No se pudo actualizar la última conexión (${describeError(err)}).`));
  }
  return device;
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

export function startServer(deps: ServerDeps): Promise<Server> {
  const limiter = new PairLimiter();
  const pairQueue = new SerialQueue();
  const { ctx } = deps;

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

  async function dispatch(route: Route, req: IncomingMessage, res: ServerResponse): Promise<unknown> {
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
        await deps.devices.remove(d.id);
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
        const out = await runFs(body, fsContextFor(ctx.paths, workspace));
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
        const out = await deps.screen.action(body.name, body.input);
        // Solo el nombre de la acción: nunca el texto escrito ni las coordenadas.
        log(`Pantalla: ${String(body.name).slice(0, 40)}.`);
        return out;
      }
    }

    // Rutas de colecciones.
    const coll: RecordCollection = deps.storage.collection(route.collection as HostCollection);
    authenticate(deps, req);
    const id = route.id ?? "";
    if (route.name === "index") return { entries: coll.index(Date.now()) };

    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      throw new HostError(400, "registro_no_valido", "El id no es válido (solo letras, números, guion y guion bajo; máximo 64 caracteres).");
    }
    switch (req.method) {
      case "GET": {
        const rec = coll.get(id);
        if (!rec) throw new HostError(404, "no_encontrado", "No existe ese registro en el host.");
        return rec;
      }
      case "PUT":
        return coll.put(parseJsonBody(await readBody(req)), id);
      case "DELETE":
        return coll.remove(id, parseDeleteBody(parseJsonBody(await readBody(req))));
      default:
        throw new HostError(405, "metodo_no_permitido", "Método no permitido para esta ruta.");
    }
  }

  /** Descarga en streaming: bytes crudos. Los errores anteriores a la cabecera salen como JSON. */
  async function handleDownload(deps: ServerDeps, req: IncomingMessage, res: ServerResponse, url: URL): Promise<number> {
    authenticate(deps, req);
    const workspace = requireToolsEnabled(deps.ctx.paths);
    const raw = url.searchParams.get("path");
    if (!raw) throw new ToolError("bad_request", "Falta el parámetro «path».");
    const abs = resolveForTransfer(raw, { workspace, home: homedir(), flavor: hostFlavor() });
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
      } else if (route.name === "upload") {
        const payload = await handleUpload(deps, req, url);
        status = 200;
        sendJson(req, res, status, payload);
      } else {
        const payload = await dispatch(route, req, res);
        status = 200;
        sendJson(req, res, status, payload);
      }
    } catch (err) {
      if (err instanceof HostError) {
        status = err.status;
        sendJson(req, res, status, { error: err.code, message: err.message });
      } else if (err instanceof ToolError) {
        status = toolErrorStatus(err.code);
        if (pattern === "/v1/tools/upload" && !req.complete) res.setHeader("Connection", "close");
        sendJson(req, res, status, { error: err.code, message: err.message });
      } else if (err instanceof ScreenError) {
        status = screenErrorStatus(err.code);
        sendJson(req, res, status, { error: err.code, message: err.message });
      } else {
        status = 500;
        logError(`Error interno en ${method} ${pattern} (${describeError(err)}).`);
        sendJson(req, res, status, { error: "interno", message: "Error interno del host." });
      }
    } finally {
      log(`${method} ${pattern} ${status} ${Date.now() - started} ms`);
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
