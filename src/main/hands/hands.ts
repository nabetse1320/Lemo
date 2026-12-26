// Manos de Lemo: archivos (files) y comandos (run_command) en el host emparejado o en este PC.
// run() nunca lanza: los errores vuelven como texto con isError.
import { randomBytes } from "node:crypto";
import { constants as fsConstants, promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  EXEC_COMMAND_MAX_CHARS,
  EXEC_MAX_TIMEOUT_MS,
  FS_BINARY_MAX_BYTES,
  PC_WORKSPACE_DIRNAME,
  TRANSFER_MAX_BYTES,
  type ExecRequest,
  type ExecResponse,
  type FsRequest,
  type FsResponse,
  type ToolsInfo,
} from "../../shared/host-protocol";
import type { ApprovalOptions, HandsApprovalHost, HandsApprovalPc, RequestApproval, Settings, SharedFile } from "../../shared/types";
import {
  isInside,
  resolveToolPath,
  runExec,
  runFs,
  checkedFs,
  type PathFlavor,
} from "../../hands-core";
import {
  HostAbortedError,
  HostApiError,
  HostAuthError,
  HostCertError,
  HostNetworkError,
  type HostClient,
} from "../host/client";
import {
  COMMAND_TOOL_NAME,
  FILES_TOOL_NAME,
  type ClaimPaths,
  type HandsCallResult,
  type HandsDeps,
  type IHands,
  type Machine,
} from "./types";

// ---------- Constantes y mensajes ----------

/** Límite del texto que vuelve al modelo. */
const RESULT_MAX_CHARS = 30_000;
/** Tiempo que se reutiliza la información del host (ToolsInfo). */
const INFO_TTL_MS = 5 * 60 * 1000;
const PC_FLAVOR: PathFlavor = process.platform === "win32" ? "win32" : "posix";
const PC_SHELL: Shell = process.platform === "win32" ? "powershell" : "bash";
const PC_TRASH_SUFFIX = " (papelera de Windows)";
const NO_HOST_MESSAGE =
  'No hay ningún host emparejado: puedes hacerlo en el PC del usuario (machine "pc") si te lo pide.';
const DENIED_TEXT = "El usuario no lo permitió.";
const PC_UNAVAILABLE_TEXT = "Ahora trabajo desde el portátil: no puedo usar tu PC desde aquí.";
const ABORTED_TEXT = "Detenido por el usuario.";
const TOOLS_DISABLED_TEXT = "Las manos del host están desactivadas. En el host: «lemo-host tools on».";
const FILE_ACTIONS = ["list", "read", "write", "edit", "mkdir", "move", "delete", "stat", "copy", "share"] as const;
// share solo muestra el archivo en el chat (no cambia nada): en el PC cuenta como lectura.
const READ_ACTIONS: ReadonlySet<string> = new Set(["list", "read", "stat", "share"]);

type FileAction = (typeof FILE_ACTIONS)[number];
type Shell = "bash" | "powershell";

// ---------- Contextos de cada equipo ----------

interface PcWhere {
  machine: "pc";
  workspace: string;
  home: string;
  flavor: PathFlavor;
  shell: Shell;
  /** Texto para mostrar en el chat y al modelo. */
  label: string;
}

interface HostWhere {
  machine: "host";
  workspace: string;
  home: string;
  flavor: PathFlavor;
  shell: Shell;
  client: HostClient;
  hostName: string;
  label: string;
}

type Where = PcWhere | HostWhere;

/** Error interno: argumentos no válidos (se devuelve como "Error: argumentos no válidos: …"). */
class InvalidArgs extends Error {}
/** Error interno: no hay host emparejado. */
class NoHostError extends Error {
  constructor() {
    super(NO_HOST_MESSAGE);
  }
}
/** Error interno: se pidió el PC y este cerebro no puede usarlo (pcAvailable false). */
class PcUnavailableError extends Error {
  constructor() {
    super(PC_UNAVAILABLE_TEXT);
  }
}

// ---------- Validación de argumentos ----------

interface FilesArgs {
  action: FileAction;
  path: string;
  machine?: Machine;
  to?: string;
  toMachine?: Machine;
  content?: string;
  oldText?: string;
  newText?: string;
  startLine?: number;
  endLine?: number;
  overwrite?: boolean;
}

interface CommandArgs {
  command: string;
  machine?: Machine;
  cwd?: string;
  timeoutSeconds: number;
}

function reqText(v: unknown, field: string): string {
  if (typeof v !== "string" || v.trim() === "") throw new InvalidArgs(`falta «${field}».`);
  return v;
}

function strOf(v: unknown, field: string): string {
  if (typeof v !== "string") throw new InvalidArgs(`«${field}» debe ser texto.`);
  return v;
}

function optText(v: unknown, field: string): string | undefined {
  if (v === undefined || v === null) return undefined;
  return strOf(v, field);
}

function optMachine(v: unknown, field: string): Machine | undefined {
  if (v === undefined || v === null) return undefined;
  if (v === "host" || v === "pc") return v;
  throw new InvalidArgs(`«${field}» debe ser «host» o «pc».`);
}

function optInt(v: unknown, field: string, min: number, max?: number): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || (max !== undefined && v > max)) {
    throw new InvalidArgs(
      max === undefined ? `«${field}» debe ser un entero de ${min} o más.` : `«${field}» debe estar entre ${min} y ${max}.`,
    );
  }
  return v;
}

function optBool(v: unknown, field: string): boolean | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "boolean") throw new InvalidArgs(`«${field}» debe ser verdadero o falso.`);
  return v;
}

function parseFiles(input: Record<string, unknown>): FilesArgs {
  const action = input.action;
  if (typeof action !== "string" || !(FILE_ACTIONS as readonly string[]).includes(action)) {
    throw new InvalidArgs(`«action» debe ser ${FILE_ACTIONS.map((a) => `«${a}»`).join(", ")}.`);
  }
  const args: FilesArgs = {
    action: action as FileAction,
    path: reqText(input.path, "path"),
    machine: optMachine(input.machine, "machine"),
  };
  switch (args.action) {
    case "write":
      args.content = strOf(input.content, "content");
      args.overwrite = optBool(input.overwrite, "overwrite");
      break;
    case "edit":
      args.oldText = reqText(input.old_text, "old_text");
      args.newText = strOf(input.new_text, "new_text");
      break;
    case "move":
      args.to = reqText(input.to, "to");
      args.overwrite = optBool(input.overwrite, "overwrite");
      break;
    case "copy":
      args.to = reqText(input.to, "to");
      args.toMachine = optMachine(input.to_machine, "to_machine");
      args.overwrite = optBool(input.overwrite, "overwrite");
      break;
    case "read":
      args.startLine = optInt(input.start_line, "start_line", 1);
      args.endLine = optInt(input.end_line, "end_line", 1);
      if (args.startLine !== undefined && args.endLine !== undefined && args.endLine < args.startLine) {
        throw new InvalidArgs("«end_line» no puede ser menor que «start_line».");
      }
      break;
    default:
      break;
  }
  return args;
}

function parseCommand(input: Record<string, unknown>): CommandArgs {
  const command = reqText(input.command, "command");
  if (command.length > EXEC_COMMAND_MAX_CHARS) {
    throw new InvalidArgs(`el comando tiene más de ${EXEC_COMMAND_MAX_CHARS} caracteres.`);
  }
  return {
    command,
    machine: optMachine(input.machine, "machine"),
    cwd: optText(input.cwd, "cwd"),
    timeoutSeconds: optInt(input.timeout_seconds, "timeout_seconds", 1, EXEC_MAX_TIMEOUT_MS / 1000) ?? 60,
  };
}

// ---------- Política de aprobación ----------

type PcKind = "read" | "change";

/** ¿Pide permiso una operación en el PC? "changes": lecturas libres; "none": nunca. */
function pcAsks(setting: HandsApprovalPc, kind: PcKind): boolean {
  if (setting === "none") return false;
  if (setting === "all") return true;
  return kind === "change";
}

/**
 * ¿Pide permiso una operación en el host? op: run_command, delete, move o change (write/edit/mkdir/copia).
 * outside: la operación toca una ruta fuera de la carpeta de trabajo del host.
 */
function hostAsks(
  setting: HandsApprovalHost,
  op: "run_command" | "delete" | "move" | "change",
  outside: boolean,
): boolean {
  if (setting === "none") return false;
  if (op === "run_command") return setting === "standard";
  if (op === "change") return outside;
  // delete y move: siempre en "standard"; en "outside", solo si tocan algo fuera.
  return setting === "standard" || outside;
}

function outsideOf(abs: string, where: HostWhere): boolean {
  return !isInside(abs, where.workspace, "posix");
}

/** ¿Pide permiso una operación de archivos (no copy ni share)? */
function fileAsks(
  action: FileAction,
  where: Where,
  abs: string,
  toAbs: string | undefined,
  s: Settings,
): boolean {
  if (where.machine === "pc") return pcAsks(s.handsApprovalPc, READ_ACTIONS.has(action) ? "read" : "change");
  switch (action) {
    case "list":
    case "read":
    case "stat":
    case "share":
      return false;
    case "delete":
      return hostAsks(s.handsApprovalHost, "delete", outsideOf(abs, where));
    case "move":
      return hostAsks(
        s.handsApprovalHost,
        "move",
        outsideOf(abs, where) || (toAbs !== undefined && outsideOf(toAbs, where)),
      );
    default:
      return hostAsks(s.handsApprovalHost, "change", outsideOf(abs, where));
  }
}

// ---------- Formato ----------

function lib(flavor: PathFlavor): typeof path.posix {
  return flavor === "win32" ? path.win32 : path.posix;
}

/** Acorta una ruta con "~" cuando está dentro de la carpeta personal. */
function shorten(abs: string, home: string, flavor: PathFlavor): string {
  const p = lib(flavor);
  const norm = (x: string): string => (flavor === "win32" ? x.toLowerCase() : x);
  const h = home.replace(/[\\/]+$/, "");
  if (h === "") return abs;
  if (norm(abs) === norm(h)) return "~";
  if (norm(abs).startsWith(norm(h) + p.sep)) return `~${abs.slice(h.length)}`;
  return abs;
}

function dec(x: number): string {
  return x.toFixed(1).replace(".", ",");
}

export function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${dec(n / 1024)} KB`;
  if (n < 1024 * 1024 * 1024) return `${dec(n / 1024 / 1024)} MB`;
  return `${dec(n / 1024 / 1024 / 1024)} GB`;
}

function fmtSeconds(ms: number): string {
  return `${dec(ms / 1000)} s`;
}

function fmtDate(ms: number): string {
  return new Date(ms).toLocaleString("es-ES");
}

function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function countLines(text: string): number {
  if (text === "") return 0;
  const n = text.split("\n").length;
  return text.endsWith("\n") ? n - 1 : n;
}

const HEAD_NOTE = "\n… (recortado)";

/** Recorta por el final del texto conservando el principio. */
function clipHead(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, Math.max(0, max - HEAD_NOTE.length)) + HEAD_NOTE;
}

/** Recorta por el principio conservando el final (salidas de comandos). */
function keepTail(text: string, max: number): string {
  if (text.length <= max) return text;
  const note = "(salida recortada: se conserva el final)\n";
  return note + text.slice(text.length - Math.max(0, max - note.length));
}

function typeLabel(type: string | undefined): string {
  switch (type) {
    case "file":
      return "archivo";
    case "dir":
      return "carpeta";
    case "link":
      return "enlace";
    default:
      return "otro";
  }
}

function basenameOf(p: string): string {
  return p.split(/[\\/]/).filter((x) => x !== "").pop() ?? p;
}

function ok(text: string): HandsCallResult {
  return { text: clipHead(text, RESULT_MAX_CHARS), isError: false };
}

function err(text: string): HandsCallResult {
  return { text: clipHead(text, RESULT_MAX_CHARS), isError: true };
}

/** Texto de resultado de una lectura: cabecera con líneas y el contenido. */
function formatRead(res: Extract<FsResponse, { op: "read" }>, from: number, label: string): string {
  const shown = countLines(res.content);
  const total = res.totalLines ?? shown;
  const header =
    shown === 0
      ? `${res.path} en ${label} (sin líneas en ese tramo; total ${total}):`
      : `${res.path} en ${label} (líneas ${from}-${from + shown - 1} de ${total}):`;
  const note = res.truncated ? "\n(archivo recortado: pide un tramo con start_line y end_line)" : "";
  const budget = RESULT_MAX_CHARS - header.length - note.length - 2;
  return `${header}\n${clipHead(res.content, budget)}${note}`;
}

function formatList(res: Extract<FsResponse, { op: "list" }>, label: string): string {
  const lines = res.entries.map((e) => {
    if (e.type === "dir") return `dir  ${e.name}/`;
    if (e.type === "file") return `file ${e.name}  ${fmtSize(e.size)}`;
    return `${e.type} ${e.name}`;
  });
  const header = `Contenido de ${res.path} en ${label} (${res.entries.length} entradas):`;
  const body = lines.length > 0 ? lines.join("\n") : "(vacía)";
  const note = res.truncated ? "\n(lista recortada: hay más entradas)" : "";
  return `${header}\n${clipHead(body, RESULT_MAX_CHARS - header.length - note.length - 2)}${note}`;
}

/** Texto para el modelo de una operación de archivos (no lectura ni lista). */
function formatFs(res: FsResponse, label: string): string {
  const verification = (res.op === "write" || res.op === "edit") && res.verified
    ? " Bytes comprobados. Si es código, verifica también el comportamiento con pruebas pertinentes."
    : "";
  switch (res.op) {
    case "write":
      return `${res.created ? "Creado" : "Sobrescrito"} ${res.path} (${fmtSize(res.size)}) en ${label}.${verification}`;
    case "edit":
      return `Editado ${res.path} (${fmtSize(res.size)}) en ${label}.${verification}`;
    case "mkdir":
      return res.created
        ? `Carpeta creada: ${res.path} en ${label}.`
        : `La carpeta ya existía: ${res.path} en ${label}.`;
    case "move":
      return `Movido ${res.path} a ${res.to} en ${label}.`;
    case "delete":
      return `Borrado ${res.path} en ${label}. Está en la papelera: ${res.trashedTo}.`;
    case "stat":
      if (!res.exists) return `No existe: ${res.path} en ${label}.`;
      return `${res.path} en ${label}: ${typeLabel(res.type)}, ${fmtSize(res.size ?? 0)}, modificado ${fmtDate(res.mtime ?? 0)}.`;
    default:
      return `Hecho en ${label}.`;
  }
}

/** Texto de una ejecución de comando: código de salida y salidas (se conserva el final). */
function formatExec(res: ExecResponse): string {
  const exit = res.exitCode !== null ? String(res.exitCode) : `ninguno (señal ${res.signal ?? "desconocida"})`;
  const head: string[] = [`Código de salida: ${exit} (${fmtSeconds(res.durationMs)})`];
  if (res.timedOut) head.push("Se agotó el tiempo.");
  if (res.truncated) head.push("La salida era demasiado larga: se recortó en el host.");
  const sections: string[] = [];
  const out = res.stdout.replace(/\s+$/, "");
  if (out !== "") sections.push(`--- salida ---\n${out}`);
  const errText = res.stderr.replace(/\s+$/, "");
  if (errText !== "") sections.push(`--- errores ---\n${errText}`);
  const body = sections.length > 0 ? sections.join("\n") : "(sin salida)";
  const headText = head.join("\n");
  return `${headText}\n${keepTail(body, RESULT_MAX_CHARS - headText.length - 2)}`;
}

// ---------- Clase principal ----------

export class Hands implements IHands {
  private infoCache: { client: HostClient; info: ToolsInfo; at: number } | null = null;
  // Cache only the bounded, formatted result. No global content store on the host.
  private readonly reads = new Map<string,{text:string;version:string;at:number}>();
  private clientForReads?: HostClient;
  private generation = 0;

  clearResults() {
    this.generation++;
    this.reads.clear();
    this.clientForReads = undefined;
  }

  private async observeFile(where:Where, abs:string, req:FsRequest, signal:AbortSignal):Promise<HandsCallResult> {
    if (where.machine === "host" && this.clientForReads !== where.client) {
      this.clearResults();
      this.clientForReads = where.client;
    }
    const key = JSON.stringify([where.machine,where.workspace,where.label,{...req,path:abs}]);
    const generation = this.generation;
    const now = Date.now();
    for (const [id,entry] of this.reads) if (now-entry.at >= 300_000) this.reads.delete(id);
    const old = this.reads.get(key);
    const res = where.machine === "host"
      ? await where.client.checkedFs(req,signal,old?.version)
      : await checkedFs(req,{...this.ctxOf(where),flavor:where.flavor,trash: p=>this.trashPc(p)},old?.version);
    this.checkAbort(signal);
    if (res.op === "unchanged") {
      if (!old || res.version !== old.version || generation !== this.generation) throw new Error("Lectura invalidada. Vuelve a consultar el origen.");
      this.reads.delete(key);
      this.reads.set(key,{...old,at:Date.now()});
      return {text:old.text,version:old.version,reused:true,isError:false};
    }
    if (res.op !== req.op) throw new Error("Respuesta de archivos inesperada.");
    const result = ok(res.op === "read" && req.op === "read" ? formatRead(res,req.start_line ?? 1,where.label)
      : res.op === "list" ? formatList(res,where.label) : formatFs(res,where.label));
    if (generation === this.generation && res.version && /^[0-9a-f]{64}$/.test(res.version)) {
      this.reads.delete(key);
      if (this.reads.size >= 32) this.reads.delete(this.reads.keys().next().value!);
      this.reads.set(key,{text:result.text,version:res.version,at:Date.now()});
      result.version = res.version;
    }
    return result;
  }

  private pcReady: Promise<void> | null = null;

  constructor(private readonly deps: HandsDeps) {}

  isEnabled(): boolean {
    return this.deps.getSettings().handsTools;
  }

  /** false si este cerebro no puede usar el PC (pcAvailable false): solo existe el host. */
  private get pcOk(): boolean {
    return this.deps.pcAvailable !== false;
  }

  forWorker(requestApproval: RequestApproval, claim: ClaimPaths): IHands {
    return new Hands({ ...this.deps, requestApproval, claim });
  }

  async promptSection(worker?: "read" | "change"): Promise<string> {
    try {
      return await this.buildPromptSection(worker);
    } catch {
      if (worker === "read") return "## Archivos\nPuedes mirar archivos y carpetas con files, en el equipo que indique el encargo.";
      if (worker) return "## Archivos y comandos\nPuedes ver y cambiar archivos (files) y ejecutar comandos (run_command) en el equipo que indique el encargo.";
      const pcLine = `- pc: el PC del usuario, carpeta de trabajo ${path.join(os.homedir(), PC_WORKSPACE_DIRNAME)}, comandos en ${PC_SHELL === "powershell" ? "PowerShell" : "bash"}.`;
      return [
        "## Archivos y comandos",
        ...(this.pcOk ? [pcLine] : []),
        this.pcOk
          ? "Por defecto, el equipo es el host emparejado si lo hay; si no, tu PC. Actúa en tu PC solo si el usuario lo pide."
          : "Actúas en el host emparejado.",
      ].join("\n");
    }
  }

  private async buildPromptSection(worker?: "read" | "change"): Promise<string> {
    const client = this.deps.host.getClient();
    const hostName = this.hostName();
    const pcWorkspace = path.join(os.homedir(), PC_WORKSPACE_DIRNAME);
    const hostLine = client ? await this.describeHost(client, hostName) : "no hay ningún host emparejado.";
    const pcShell = PC_SHELL === "powershell" ? "PowerShell" : "bash";
    const pcOs = process.platform === "win32" ? "Windows" : process.platform;
    if (worker) {
      const change = worker === "change";
      return [
        change ? "## Archivos y comandos" : "## Archivos",
        change
          ? "Puedes ver y cambiar archivos (files) y ejecutar comandos (run_command):"
          : "Puedes mirar archivos y carpetas con files (list, read y stat), sin cambiar nada:",
        `- host: ${hostLine}`,
        ...(this.pcOk ? [`- pc: el PC del usuario (${pcOs}), carpeta de trabajo ${pcWorkspace}${change ? `, comandos en ${pcShell}` : ""}.`] : []),
        `Trabaja en el equipo y las rutas que indique el encargo. Si no dice equipo, es ${client || !this.pcOk ? "el host" : "el PC"}. Las rutas relativas van dentro de la carpeta de trabajo; «~» es la carpeta personal.`,
        `No leas${change ? " ni toques" : ""} archivos de secretos o credenciales (claves, contraseñas, .env, tokens). Si hace falta permiso y el usuario lo niega, no insistas.`,
        ...(change ? [
          "Los comandos no son interactivos. En el host, sudo funciona sin contraseña: úsalo solo si el encargo lo necesita. Cambia los archivos con files, no con comandos: así se evita pisar a otro subagente.",
          "Borrar manda los archivos a la papelera.",
        ] : []),
      ].join("\n");
    }
    if (!this.pcOk) {
      return [
        "## Archivos y comandos",
        "Puedes ver y cambiar archivos (files) y ejecutar comandos (run_command) en este equipo:",
        `- host: ${hostLine}`,
        client ? "Actúas siempre en el host." : "No hay ningún equipo disponible para archivos ni comandos ahora.",
        "Reglas:",
        "- Las rutas relativas van dentro de la carpeta de trabajo del host; «~» es su carpeta personal. Para archivos nuevos, usa la carpeta de trabajo.",
        "- No leas ni toques archivos de secretos o credenciales (claves, contraseñas, .env, tokens) salvo que el usuario lo pida.",
        "- Los comandos no son interactivos: no pueden pedir contraseñas ni confirmaciones. En el host, sudo funciona sin contraseña: úsalo solo cuando haga falta y explica por qué.",
        "- Borrar manda los archivos a la papelera; nunca se borran del todo.",
        "- Si el usuario pide descargar o conseguir un archivo (o «pásamelo»), déjaselo en el chat con la acción share.",
        "- Las acciones que cambian algo piden confirmación al usuario; si la rechaza, no insistas.",
        "- Cuando termines, di en qué equipo y en qué ruta completa están los archivos.",
      ].join("\n");
    }
    return [
      "## Archivos y comandos",
      "Puedes ver y cambiar archivos (files) y ejecutar comandos (run_command) en estos equipos:",
      `- host: ${hostLine}`,
      `- pc: el PC del usuario (${pcOs}), carpeta de trabajo ${pcWorkspace}, comandos en ${pcShell}.`,
      client
        ? "Por defecto actúas en el host."
        : "Sin host emparejado, el equipo por defecto es el PC del usuario.",
      "Reglas:",
      '- Actúa en el PC (machine "pc") solo si el usuario lo pide de forma explícita («en mi PC», «en este equipo»).',
      "- Las rutas relativas van dentro de la carpeta de trabajo del equipo; «~» es la carpeta personal. Para archivos nuevos, usa la carpeta de trabajo.",
      "- No leas ni toques archivos de secretos o credenciales (claves, contraseñas, .env, tokens) salvo que el usuario lo pida.",
      "- Los comandos no son interactivos: no pueden pedir contraseñas ni confirmaciones. En el host, sudo funciona sin contraseña: úsalo solo cuando haga falta y explica por qué.",
      "- Borrar manda los archivos a la papelera; nunca se borran del todo.",
      "- Si el usuario pide descargar o conseguir un archivo (o «pásamelo»), déjaselo en el chat con la acción share.",
      "- Las acciones que cambian algo piden confirmación al usuario; si la rechaza, no insistas.",
      "- Cuando termines, di en qué equipo y en qué ruta completa están los archivos.",
    ].join("\n");
  }

  private async describeHost(client: HostClient, name: string | undefined): Promise<string> {
    const shownName = name ?? "host";
    try {
      const info = await this.hostInfo(client);
      const shell = info.shell === "powershell" ? "PowerShell" : "bash";
      return `${info.hostName || shownName} (${info.platform}), carpeta de trabajo ${info.workspace}, comandos en ${shell}.`;
    } catch (e) {
      this.infoCache = null;
      return `${shownName} está emparejado, pero ${unavailableReason(e)}.`;
    }
  }

  describe(name: string, input: Record<string, unknown>): string {
    const obj = input ?? {};
    try {
      if (name === COMMAND_TOOL_NAME) {
        return `Ejecutando en ${this.labelOf(obj.machine)}: ${clip(str(obj.command), 60)}`;
      }
      if (name === FILES_TOOL_NAME) {
        const where = this.labelOf(obj.machine);
        const p = basenameOf(str(obj.path));
        switch (str(obj.action)) {
          case "list":
            return `Listando ${str(obj.path)} en ${where}`;
          case "read":
            return `Leyendo ${p} en ${where}`;
          case "write":
            return `Escribiendo ${p} en ${where}`;
          case "edit":
            return `Editando ${p} en ${where}`;
          case "mkdir":
            return `Creando la carpeta ${p} en ${where}`;
          case "move":
            return `Moviendo ${p} en ${where}`;
          case "delete":
            return `Borrando ${p} en ${where}`;
          case "stat":
            return `Revisando ${p} en ${where}`;
          case "share":
            return `Preparando ${p} para descargar desde ${where}`;
          case "copy":
            return `Copiando ${p} a ${this.labelOf(obj.to_machine ?? obj.machine)}`;
          default:
            return `Archivos en ${where}`;
        }
      }
    } catch {
      // Se usa la etiqueta genérica de abajo.
    }
    return name === COMMAND_TOOL_NAME ? "Ejecutando un comando" : "Archivos";
  }

  async run(name: string, input: Record<string, unknown>, signal: AbortSignal): Promise<HandsCallResult> {
    try {
      this.checkAbort(signal);
      const obj = input ?? {};
      if (name === FILES_TOOL_NAME) return await this.runFiles(parseFiles(obj), signal);
      if (name === COMMAND_TOOL_NAME) return await this.runCommand(parseCommand(obj), signal);
      return err(`Error: herramienta desconocida: ${name}.`);
    } catch (e) {
      return this.failure(e);
    }
  }

  // ---------- Equipos ----------

  private hostName(): string | undefined {
    return this.deps.host.hostName();
  }

  private defaultMachine(): Machine {
    return this.deps.host.getClient() !== null ? "host" : "pc";
  }

  /** Etiqueta de un equipo (para describe): "tu PC" o el nombre del host. */
  private labelOf(v: unknown): string {
    const m: Machine = v === "pc" || v === "host" ? v : this.defaultMachine();
    return m === "pc" ? "tu PC" : (this.hostName() ?? "host");
  }

  private async whereOf(machine: Machine): Promise<Where> {
    if (machine === "pc") {
      if (!this.pcOk) throw new PcUnavailableError();
      const workspace = path.join(os.homedir(), PC_WORKSPACE_DIRNAME);
      if (!this.pcReady) {
        this.pcReady = fsp.mkdir(workspace, { recursive: true }).then(
          () => undefined,
          (e: unknown) => {
            this.pcReady = null;
            throw e;
          },
        );
      }
      await this.pcReady;
      return { machine: "pc", workspace, home: os.homedir(), flavor: PC_FLAVOR, shell: PC_SHELL, label: "tu PC" };
    }
    const client = this.deps.host.getClient();
    if (!client) throw new NoHostError();
    const info = await this.hostInfo(client);
    const hostName = this.hostName() ?? info.hostName ?? "host";
    return {
      machine: "host",
      workspace: info.workspace,
      home: info.home,
      flavor: "posix",
      shell: info.shell,
      client,
      hostName,
      label: `${hostName} (portátil)`,
    };
  }

  /** Información del host, reutilizada durante 5 minutos para el mismo emparejamiento. */
  private async hostInfo(client: HostClient): Promise<ToolsInfo> {
    const c = this.infoCache;
    if (c && c.client === client && Date.now() - c.at < INFO_TTL_MS) return c.info;
    const info = await client.toolsInfo();
    if (!info.enabled) throw new HostApiError(TOOLS_DISABLED_TEXT, 403, "tools_disabled");
    this.infoCache = { client, info, at: Date.now() };
    return info;
  }

  private fs(where: Where, req: FsRequest, signal: AbortSignal): Promise<FsResponse> {
    if (where.machine === "host") return where.client.fs(req, signal);
    return runFs(req, {
      workspace: where.workspace,
      home: where.home,
      flavor: where.flavor,
      trash: (abs) => this.trashPc(abs),
    });
  }

  private async trashPc(abs: string): Promise<string> {
    await this.deps.trashLocal(abs);
    return `${abs}${PC_TRASH_SUFFIX}`;
  }

  private ctxOf(where: Where): { workspace: string; home: string } {
    return { workspace: where.workspace, home: where.home };
  }

  private checkAbort(signal: AbortSignal): void {
    if (signal.aborted) throw new HostAbortedError(ABORTED_TEXT);
  }

  /** Pide permiso con una tarjeta en el chat. Devuelve false si el usuario lo rechaza. */
  private async approved(summary: string, opts?: ApprovalOptions): Promise<boolean> {
    return this.deps.requestApproval(summary, opts);
  }

  // ---------- Archivos ----------

  private async runFiles(a: FilesArgs, signal: AbortSignal): Promise<HandsCallResult> {
    if (a.action === "copy") return this.runCopy(a, signal);
    const machine = a.machine ?? this.defaultMachine();
    const where = await this.whereOf(machine);
    const abs = resolveToolPath(a.path, this.ctxOf(where), where.flavor);
    if (a.action === "share") return this.runShare(a, where, abs, signal);

    const toAbs = a.to !== undefined ? resolveToolPath(a.to, this.ctxOf(where), where.flavor) : undefined;
    // Crear una carpeta que ya existe no hace nada: no hay que reservarla.
    const looks = READ_ACTIONS.has(a.action);
    const claimed = looks || a.action === "mkdir" ? undefined : this.deps.claim?.(where.machine, toAbs === undefined ? [abs] : [abs, toAbs], where.flavor);
    if (typeof claimed === "string") return err(claimed);
    if (fileAsks(a.action, where, abs, toAbs, this.deps.getSettings())) {
      const outside = where.machine === "host" && outsideOf(abs, where);
      const summary = fileSummary(a.action, where, abs, toAbs, outside, a);
      const adds = a.action === "write" || a.action === "edit" || a.action === "mkdir";
      const opts = where.machine === "host" ? undefined : looks ? { reads: abs } : adds ? { changes: abs } : undefined;
      if (!(await this.approved(summary, opts))) {
        claimed?.();
        return err(DENIED_TEXT);
      }
    }
    this.checkAbort(signal);

    const req = buildFsRequest(a);
    if (req.op === "read" || req.op === "stat" || req.op === "list") return this.observeFile(where,abs,req,signal);
    const res = await this.fs(where, req, signal);
    this.checkAbort(signal);
    return ok(formatFs(res, where.label));
  }

  /** share: comprueba que es un archivo pequeño y lo muestra en el chat con botón de descarga. */
  private async runShare(a: FilesArgs, where: Where, abs: string, signal: AbortSignal): Promise<HandsCallResult> {
    const st = await this.fs(where, { op: "stat", path: a.path }, signal);
    if (st.op !== "stat" || !st.exists) return err(`Error: no existe ${abs} en ${where.label}.`);
    if (st.type === "dir") return err("Error: solo se pueden compartir archivos, no carpetas.");
    const size = st.size ?? 0;
    if (size > TRANSFER_MAX_BYTES) {
      return err(`Error: ${st.path} pesa ${fmtSize(size)}; el máximo para compartir es 2 GB.`);
    }
    if (where.machine === "pc" && pcAsks(this.deps.getSettings().handsApprovalPc, "read")) {
      const summary = [`Compartir un archivo en el chat desde ${where.label}`, shorten(st.path, where.home, where.flavor)].join("\n");
      if (!(await this.approved(summary))) return err(DENIED_TEXT);
    }
    this.checkAbort(signal);
    const name = basenameOf(st.path);
    const file: SharedFile = {
      id: randomBytes(12).toString("base64url"),
      name,
      size,
      machine: where.machine,
      path: st.path,
      hostName: where.machine === "host" ? where.hostName : undefined,
    };
    this.deps.shareFile(file);
    return ok(`Compartí ${name} (${fmtSize(size)}) en el chat; el usuario puede descargarlo.`);
  }

  /**
   * copy entre equipos. host→pc y pc→host usan los streams (sin límite de 4 MB). host→host usa la
   * vía de archivos con base64 (hasta 4 MB); pc→pc es una copia local.
   */
  private async runCopy(a: FilesArgs, signal: AbortSignal): Promise<HandsCallResult> {
    const fromM = a.machine ?? this.defaultMachine();
    const toM = a.toMachine ?? fromM;
    const src = await this.whereOf(fromM);
    const dst = await this.whereOf(toM);
    const to = a.to ?? "";
    const srcAbs = resolveToolPath(a.path, this.ctxOf(src), src.flavor);
    const dstAbs = resolveToolPath(to, this.ctxOf(dst), dst.flavor);
    const overwrite = a.overwrite ?? false;
    const claimed = this.deps.claim?.(dst.machine, [dstAbs], dst.flavor);
    if (typeof claimed === "string") return err(claimed);
    const s = this.deps.getSettings();
    const dstOutside = dst.machine === "host" && outsideOf(dstAbs, dst);
    const asks =
      (src.machine === "pc" && pcAsks(s.handsApprovalPc, "read")) ||
      (dst.machine === "pc" ? pcAsks(s.handsApprovalPc, "change") : hostAsks(s.handsApprovalHost, "change", dstOutside));
    if (asks) {
      const summary = [
        `Copiar un archivo de ${src.label} a ${dst.label}${dstOutside ? ", fuera de la carpeta de trabajo" : ""}`,
        `De: ${shorten(srcAbs, src.home, src.flavor)}`,
        `A: ${shorten(dstAbs, dst.home, dst.flavor)}`,
      ].join("\n");
      if (!(await this.approved(summary))) {
        claimed?.();
        return err(DENIED_TEXT);
      }
    }
    this.checkAbort(signal);

    const st = await this.fs(src, { op: "stat", path: a.path }, signal);
    if (st.op !== "stat" || !st.exists) return err(`Error: no existe ${srcAbs} en ${src.label}.`);
    if (st.type === "dir") return err("Error: no se pueden copiar carpetas; copia los archivos uno a uno.");
    const size = st.size ?? 0;

    if (src.machine === "host" && dst.machine === "pc") {
      return this.copyHostToPc(src, a.path, dst, dstAbs, overwrite, signal);
    }
    if (src.machine === "pc" && dst.machine === "host") {
      return this.copyPcToHost(srcAbs, src, dst, to, overwrite, signal);
    }
    if (src.machine === "pc" && dst.machine === "pc") {
      return this.copyPcToPc(srcAbs, dstAbs, dst, size, overwrite, src, signal);
    }
    // host → host: vía de archivos en base64.
    if (size > FS_BINARY_MAX_BYTES) {
      return err(
        `Error: ${srcAbs} pesa ${fmtSize(size)} y con esta vía el máximo para copiar entre dos equipos del host es 4 MB.`,
      );
    }
    const rd = await this.fs(src, { op: "read", path: a.path, encoding: "base64" }, signal);
    if (rd.op !== "read" || rd.truncated) return err(`Error: ${srcAbs} es demasiado grande para copiarlo.`);
    const wr = await this.fs(
      dst,
      { op: "write", path: to, content: rd.content, encoding: "base64", overwrite },
      signal,
    );
    if (wr.op !== "write") return err("Error: respuesta no válida del host.");
    return ok(
      `Copiado ${srcAbs} de ${src.label} a ${wr.path} de ${dst.label}, ${fmtSize(wr.size)}${wr.created ? "" : " (sobrescribiendo el existente)"}.`,
    );
  }

  private async copyHostToPc(
    src: HostWhere,
    srcPath: string,
    dst: PcWhere,
    dstAbs: string,
    overwrite: boolean,
    signal: AbortSignal,
  ): Promise<HandsCallResult> {
    await fsp.mkdir(lib(dst.flavor).dirname(dstAbs), { recursive: true });
    if (!overwrite && (await pathExists(dstAbs))) return err(`Error: ya existe ${dstAbs} en tu PC.`);
    const r = await src.client.download(srcPath, dstAbs, signal);
    return ok(`Copiado ${r.path} de ${src.label} a ${dstAbs} de ${dst.label}, ${fmtSize(r.size)}.`);
  }

  private async copyPcToHost(
    srcAbs: string,
    src: PcWhere,
    dst: HostWhere,
    to: string,
    overwrite: boolean,
    signal: AbortSignal,
  ): Promise<HandsCallResult> {
    const r = await dst.client.upload(srcAbs, to, overwrite, signal);
    if (r.op !== "write") return err("Error: respuesta no válida del host.");
    return ok(`Copiado ${srcAbs} de ${src.label} a ${r.path} de ${dst.label}, ${fmtSize(r.size)}.`);
  }

  private async copyPcToPc(
    srcAbs: string,
    dstAbs: string,
    dst: PcWhere,
    size: number,
    overwrite: boolean,
    src: PcWhere,
    signal: AbortSignal,
  ): Promise<HandsCallResult> {
    this.checkAbort(signal);
    await fsp.mkdir(lib(dst.flavor).dirname(dstAbs), { recursive: true });
    try {
      await fsp.copyFile(srcAbs, dstAbs, overwrite ? 0 : fsConstants.COPYFILE_EXCL);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") return err(`Error: ya existe ${dstAbs} en tu PC.`);
      throw e;
    }
    return ok(`Copiado ${srcAbs} de ${src.label} a ${dstAbs} de ${dst.label}, ${fmtSize(size)}.`);
  }

  // ---------- Comandos ----------

  private async runCommand(a: CommandArgs, signal: AbortSignal): Promise<HandsCallResult> {
    const machine = a.machine ?? this.defaultMachine();
    const where = await this.whereOf(machine);
    const cwdAbs = a.cwd !== undefined ? resolveToolPath(a.cwd, this.ctxOf(where), where.flavor) : where.workspace;
    const s = this.deps.getSettings();
    const asks =
      where.machine === "pc"
        ? pcAsks(s.handsApprovalPc, "change")
        : hostAsks(s.handsApprovalHost, "run_command", false);
    if (asks) {
      const summary = [
        `Ejecutar un comando en ${where.label}`,
        `$ ${clip(a.command, 2000)}`,
        `Carpeta: ${shorten(cwdAbs, where.home, where.flavor)}`,
      ].join("\n");
      if (!(await this.approved(summary))) return err(DENIED_TEXT);
    }
    this.checkAbort(signal);

    const req: ExecRequest = { command: a.command, timeoutMs: a.timeoutSeconds * 1000 };
    if (a.cwd !== undefined) req.cwd = a.cwd;
    const res =
      where.machine === "pc"
        ? await runExec(req, { shell: where.shell, workspace: where.workspace, home: where.home, flavor: where.flavor, signal })
        : await where.client.exec(req, signal);
    this.checkAbort(signal);
    return ok(formatExec(res));
  }

  // ---------- Errores ----------

  private failure(e: unknown): HandsCallResult {
    if (e instanceof HostAbortedError) return err(ABORTED_TEXT);
    if (e instanceof InvalidArgs) return err(`Error: argumentos no válidos: ${e.message}`);
    if (e instanceof PcUnavailableError) return err(PC_UNAVAILABLE_TEXT);
    this.infoCache = null;
    if (e instanceof NoHostError) return err(NO_HOST_MESSAGE);
    if (e instanceof HostNetworkError) {
      return err(
        `El portátil (${this.hostName() ?? "host"}) no responde. Dile al usuario que no está disponible y pregúntale si quiere hacerlo en su PC.`,
      );
    }
    if (e instanceof HostAuthError || e instanceof HostCertError) return err(e.message);
    if (e instanceof HostApiError && e.code === "tools_disabled") return err(TOOLS_DISABLED_TEXT);
    const message = e instanceof Error ? e.message : "algo salió mal.";
    return err(`Error: ${message}`);
  }
}

// ---------- Funciones auxiliares ----------

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function unavailableReason(e: unknown): string {
  if (e instanceof HostNetworkError) return "no responde ahora";
  if (e instanceof HostApiError && e.code === "tools_disabled") return "sus herramientas están desactivadas («lemo-host tools on»)";
  if (e instanceof HostAuthError) return "ya no reconoce este equipo";
  if (e instanceof HostCertError) return "su certificado no coincide";
  return "no se puede usar ahora";
}

async function pathExists(abs: string): Promise<boolean> {
  try {
    await fsp.access(abs);
    return true;
  } catch {
    return false;
  }
}

function buildFsRequest(a: FilesArgs): FsRequest {
  switch (a.action) {
    case "list":
      return { op: "list", path: a.path };
    case "read": {
      const req: FsRequest = { op: "read", path: a.path };
      if (req.op === "read") {
        if (a.startLine !== undefined) req.start_line = a.startLine;
        if (a.endLine !== undefined) req.end_line = a.endLine;
      }
      return req;
    }
    case "write": {
      const req: FsRequest = { op: "write", path: a.path, content: a.content ?? "" };
      if (req.op === "write" && a.overwrite !== undefined) req.overwrite = a.overwrite;
      return req;
    }
    case "edit":
      return { op: "edit", path: a.path, old_text: a.oldText ?? "", new_text: a.newText ?? "" };
    case "mkdir":
      return { op: "mkdir", path: a.path };
    case "move": {
      const req: FsRequest = { op: "move", path: a.path, to: a.to ?? "" };
      if (req.op === "move" && a.overwrite !== undefined) req.overwrite = a.overwrite;
      return req;
    }
    case "delete":
      return { op: "delete", path: a.path };
    default:
      return { op: "stat", path: a.path };
  }
}

/** Tarjeta de aprobación de una operación de archivos: frase, y luego detalles. */
function fileSummary(
  action: FileAction,
  where: Where,
  abs: string,
  toAbs: string | undefined,
  outside: boolean,
  a: FilesArgs,
): string {
  const at = where.label;
  const scope = outside ? " fuera de la carpeta de trabajo" : "";
  const shown = shorten(abs, where.home, where.flavor);
  const details: string[] = [shown];
  let sentence: string;
  switch (action) {
    case "list":
      sentence = `Listar una carpeta en ${at}`;
      break;
    case "read":
      sentence = `Leer un archivo en ${at}`;
      break;
    case "stat":
      sentence = `Mirar un archivo en ${at}`;
      break;
    case "write":
      sentence = `Escribir un archivo${scope} en ${at}`;
      break;
    case "edit":
      sentence = `Editar un archivo${scope} en ${at}`;
      details.push(`Cambiar «${clip(a.oldText ?? "", 80)}» por «${clip(a.newText ?? "", 80)}»`);
      break;
    case "mkdir":
      sentence = `Crear una carpeta${scope} en ${at}`;
      break;
    case "move":
      sentence = `Mover o renombrar${scope} en ${at}`;
      details.push(`→ ${shorten(toAbs ?? "", where.home, where.flavor)}`);
      break;
    case "delete":
      sentence = `Borrar en ${at} (va a la papelera)`;
      break;
    default:
      sentence = `Usar un archivo en ${at}`;
  }
  return [sentence, ...details].join("\n");
}
