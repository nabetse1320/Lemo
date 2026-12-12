// Configuración de los servicios conectados (MCP): lo que se guarda cifrado en secrets.json, su
// validación al cargar y al guardar desde Ajustes, y los prefijos de las herramientas.
import { randomBytes } from "node:crypto";
import { MCP_APPROVALS, type McpApproval, type McpServerInput, type McpTransport } from "../../shared/types";

/** Servidor MCP guardado. URL, argumentos, variables y cabeceras pueden llevar claves: todo va cifrado. */
export interface McpServerConfig {
  id: string;
  name: string;
  transport: McpTransport;
  /** http: dirección del servidor (https, o http solo en localhost). */
  url?: string;
  /** http: cabeceras fijas, p. ej. Authorization con una clave del servicio. */
  headers?: Record<string, string>;
  /** stdio: programa que se ejecuta (npx, uvx, node, ruta a un .exe…). */
  command?: string;
  args?: string[];
  cwd?: string;
  /** stdio: variables de entorno añadidas a las básicas del sistema. */
  env?: Record<string, string>;
  enabled: boolean;
  approval: McpApproval;
  /** Solo en la app: el usuario lo copió al Lemo Host (tareas programadas). */
  onHost?: boolean;
}

/** Sesión OAuth de un servidor http (forma del SDK de MCP, guardada tal cual). */
export interface McpOAuthState {
  /** Cliente registrado (registro dinámico) y la redirección con que se registró. */
  clientInformation?: Record<string, unknown>;
  redirectUrl?: string;
  tokens?: Record<string, unknown>;
  codeVerifier?: string;
  discovery?: Record<string, unknown>;
}

export interface McpSecrets {
  servers: McpServerConfig[];
  /** Por id de servidor. */
  oauth: Record<string, McpOAuthState>;
}

export const MAX_MCP_SERVERS = 30;
const MAX_NAME = 40;
const MAX_URL = 2000;
const MAX_COMMAND = 500;
const MAX_ARGS = 60;
const MAX_ARG = 2000;
const MAX_VARS = 50;
const MAX_VAR_VALUE = 8000;
const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/;
const ID = /^[a-z0-9]{1,32}$/;

type Raw = Record<string, unknown>;

function isRecord(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---------- Carga (secrets.json) ----------

/** Copia solo lo válido de lo leído de secrets.json. undefined si no hay nada que conservar. */
export function sanitizeMcp(value: unknown): McpSecrets | undefined {
  if (!isRecord(value)) return undefined;
  const servers: McpServerConfig[] = [];
  const seen = new Set<string>();
  if (Array.isArray(value.servers)) {
    for (const raw of value.servers) {
      const server = sanitizeServer(raw);
      if (server && !seen.has(server.id) && servers.length < MAX_MCP_SERVERS) {
        seen.add(server.id);
        servers.push(server);
      }
    }
  }
  const oauth: Record<string, McpOAuthState> = {};
  if (isRecord(value.oauth)) {
    for (const [id, raw] of Object.entries(value.oauth)) {
      if (!seen.has(id) || !isRecord(raw)) continue;
      const state: McpOAuthState = {};
      if (isRecord(raw.clientInformation)) state.clientInformation = raw.clientInformation;
      if (typeof raw.redirectUrl === "string") state.redirectUrl = raw.redirectUrl;
      if (isRecord(raw.tokens)) state.tokens = raw.tokens;
      if (typeof raw.codeVerifier === "string") state.codeVerifier = raw.codeVerifier;
      if (isRecord(raw.discovery)) state.discovery = raw.discovery;
      if (Object.keys(state).length > 0) oauth[id] = state;
    }
  }
  if (servers.length === 0) return undefined;
  return { servers, oauth };
}

function sanitizeServer(raw: unknown): McpServerConfig | null {
  if (!isRecord(raw)) return null;
  const { id, name, transport } = raw;
  if (typeof id !== "string" || !ID.test(id)) return null;
  if (typeof name !== "string" || name.trim() === "") return null;
  if (transport !== "http" && transport !== "stdio") return null;
  const approval = MCP_APPROVALS.includes(raw.approval as McpApproval) ? (raw.approval as McpApproval) : "writes";
  const server: McpServerConfig = {
    id,
    name: name.trim().slice(0, MAX_NAME),
    transport,
    enabled: raw.enabled !== false,
    approval,
  };
  if (raw.onHost === true) server.onHost = true;
  if (transport === "http") {
    if (typeof raw.url !== "string" || !isAllowedUrl(raw.url)) return null;
    server.url = raw.url;
    const headers = stringMap(raw.headers);
    if (headers) server.headers = headers;
  } else {
    if (typeof raw.command !== "string" || raw.command.trim() === "") return null;
    server.command = raw.command;
    if (Array.isArray(raw.args)) server.args = raw.args.filter((a): a is string => typeof a === "string");
    if (typeof raw.cwd === "string" && raw.cwd !== "") server.cwd = raw.cwd;
    const env = stringMap(raw.env);
    if (env) server.env = env;
  }
  return server;
}

function stringMap(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === "string") out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

// ---------- Validación de lo que llega de Ajustes ----------

/**
 * Valida un alta o cambio y devuelve el servidor a guardar. `existing` es el servidor guardado con
 * ese id (cambio) o undefined (alta). Lanza Error en español si algo no sirve.
 */
export function buildServerConfig(input: unknown, existing: McpServerConfig | undefined): McpServerConfig {
  if (!isRecord(input)) throw new Error("Datos del servicio no válidos.");
  const name = typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim() : "";
  if (name === "") throw new Error("Ponle un nombre al servicio.");
  if (name.length > MAX_NAME) throw new Error(`El nombre puede tener como máximo ${MAX_NAME} caracteres.`);
  const transport = input.transport;
  if (transport !== "http" && transport !== "stdio") throw new Error("Elige cómo conectar: URL o programa.");
  const approval =
    input.approval === undefined
      ? (existing?.approval ?? "writes")
      : MCP_APPROVALS.includes(input.approval as McpApproval)
        ? (input.approval as McpApproval)
        : null;
  if (approval === null) throw new Error("Opción de permisos no válida.");

  const server: McpServerConfig = {
    id: existing?.id ?? newServerId(),
    name,
    transport,
    enabled: typeof input.enabled === "boolean" ? input.enabled : (existing?.enabled ?? true),
    approval,
  };
  if (existing?.onHost) server.onHost = true;

  if (transport === "http") {
    const url = typeof input.url === "string" ? input.url.trim() : "";
    if (url === "") throw new Error("Escribe la URL del servidor MCP.");
    if (url.length > MAX_URL) throw new Error("La URL es demasiado larga.");
    if (!isAllowedUrl(url)) {
      throw new Error("La URL debe empezar por https:// (o http:// solo para localhost).");
    }
    server.url = url;
    const headers = mergeVars(input.headers, existing?.transport === "http" ? existing.headers : undefined, "header");
    if (headers) server.headers = headers;
  } else {
    const command = typeof input.command === "string" ? input.command.trim() : "";
    if (command === "") throw new Error("Escribe el programa que inicia el servidor (por ejemplo npx).");
    if (command.length > MAX_COMMAND) throw new Error("El programa es demasiado largo.");
    server.command = command;
    if (input.args !== undefined) {
      if (!Array.isArray(input.args) || input.args.some((a) => typeof a !== "string")) {
        throw new Error("Argumentos no válidos.");
      }
      const args = (input.args as string[]).filter((a) => a !== "");
      if (args.length > MAX_ARGS) throw new Error(`Como máximo ${MAX_ARGS} argumentos.`);
      if (args.some((a) => a.length > MAX_ARG)) throw new Error("Hay un argumento demasiado largo.");
      if (args.length > 0) server.args = args;
    }
    const cwd = typeof input.cwd === "string" ? input.cwd.trim() : "";
    if (cwd !== "") server.cwd = cwd;
    const env = mergeVars(input.env, existing?.transport === "stdio" ? existing.env : undefined, "env");
    if (env) server.env = env;
  }
  return server;
}

/** Une las variables o cabeceras recibidas con las guardadas: null = conservar el valor guardado. */
function mergeVars(
  value: unknown,
  saved: Record<string, string> | undefined,
  kind: "env" | "header",
): Record<string, string> | undefined {
  if (value === undefined) return saved;
  if (!isRecord(value)) throw new Error(kind === "env" ? "Variables no válidas." : "Cabeceras no válidas.");
  const entries = Object.entries(value);
  if (entries.length > MAX_VARS) throw new Error(`Como máximo ${MAX_VARS} ${kind === "env" ? "variables" : "cabeceras"}.`);
  const out: Record<string, string> = {};
  for (const [key, v] of entries) {
    const valid = kind === "env" ? VAR_NAME.test(key) : HEADER_NAME.test(key);
    if (!valid) {
      throw new Error(kind === "env" ? `Nombre de variable no válido: ${key}` : `Nombre de cabecera no válido: ${key}`);
    }
    if (v === null) {
      const old = saved?.[key];
      if (old === undefined) throw new Error(`Falta el valor de ${key}.`);
      out[key] = old;
    } else if (typeof v === "string") {
      if (v.length > MAX_VAR_VALUE) throw new Error(`El valor de ${key} es demasiado largo.`);
      if (kind === "header" && /[\r\n]/.test(v)) throw new Error(`El valor de ${key} no puede tener saltos de línea.`);
      out[key] = v;
    } else {
      throw new Error(`Valor no válido para ${key}.`);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** El servidor tal como se envía al Lemo Host (sin los campos propios de la app). */
export function hostServerOf(config: McpServerConfig): McpServerConfig {
  const { onHost: _onHost, ...rest } = config;
  return structuredClone(rest);
}

/** https en cualquier sitio; http solo en el propio equipo (servidores de pruebas o locales). */
export function isAllowedUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === "https:") return true;
  if (url.protocol !== "http:") return false;
  return url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
}

function newServerId(): string {
  return randomBytes(6).toString("hex");
}

// ---------- Prefijos y nombres de herramientas ----------

/** Nombres de herramienta válidos en todos los proveedores: [a-zA-Z0-9_-], hasta 64. */
export const MAX_TOOL_NAME = 64;
const MAX_PREFIX = 20;

/** Prefijo base a partir del nombre: "Correo de Gmail" → "correo_de_gmail". */
export function basePrefix(name: string): string {
  const ascii = name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, MAX_PREFIX)
    .replace(/_+$/g, "");
  return ascii || "mcp";
}

/** Prefijo único de cada servidor, en el orden de la lista (el segundo "gmail" pasa a "gmail2"). */
export function assignPrefixes(servers: readonly McpServerConfig[]): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>();
  for (const server of servers) {
    const base = basePrefix(server.name);
    let prefix = base;
    for (let n = 2; used.has(prefix); n++) prefix = `${base.slice(0, MAX_PREFIX - String(n).length)}${n}`;
    used.add(prefix);
    out.set(server.id, prefix);
  }
  return out;
}

/** Nombre de la herramienta para el modelo: "<prefijo>__<herramienta>", limpio y como máximo de 64. */
export function exposedToolName(prefix: string, tool: string): string {
  const clean = tool.replace(/[^A-Za-z0-9_-]+/g, "_") || "tool";
  return `${prefix}__${clean}`.slice(0, MAX_TOOL_NAME);
}
