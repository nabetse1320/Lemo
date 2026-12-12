// Gestor de los servicios conectados (MCP) en la app de escritorio: guarda los servidores (cifrados en
// secrets.json), mantiene una conexión por servidor activo, hace el inicio de sesión OAuth cuando el
// usuario pulsa «Conectar» y prepara, al empezar cada conversación, las herramientas para los motores.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { McpServerView, McpStatus, RequestApproval } from "../../shared/types";
import type { ISecretStore } from "../auth/types";
import { startLoopback } from "../auth/loopback";
import { randomToken } from "../auth/pkce";
import {
  MAX_MCP_SERVERS,
  assignPrefixes,
  buildServerConfig,
  type McpOAuthState,
  type McpSecrets,
  type McpServerConfig,
} from "./config";
import { LemoOAuthProvider, MCP_CALLBACK_PATH, MCP_CALLBACK_PORT, callbackUrl, type OAuthStateStore } from "./oauth";
import { buildToolset, type IMcp, type McpToolset } from "./toolset";

const CONNECT_TIMEOUT_MS = 60_000;
const LIST_TIMEOUT_MS = 10_000;
/** Lo que espera una conversación nueva a que conecten los servidores (los lentos siguen en segundo plano). */
const PREPARE_WAIT_MS = 12_000;
const LOGIN_TIMEOUT_MS = 5 * 60_000;
const STDERR_LINES = 8;
const BACKGROUND_START_MS = 5_000;

interface Conn {
  config: McpServerConfig;
  status: McpStatus;
  error?: string;
  client: Client | null;
  tools: Tool[];
  connecting: Promise<void> | null;
  stderr: string[];
  /** Sube en cada desconexión: una conexión en curso de antes no se adopta. */
  gen: number;
}

export interface McpManagerDeps {
  secrets: ISecretStore;
  requestApproval: RequestApproval;
  /** Abre una URL en el navegador del usuario (inicio de sesión OAuth). */
  openExternal: (url: string) => Promise<void>;
  /** Se llama con la lista nueva cada vez que cambia algo (estado, herramientas, servidores). */
  onChange: (servers: McpServerView[]) => void;
  clientVersion: string;
  /** Estado del servidor en el Lemo Host, si se conoce (solo la app; ver McpServerView.host). */
  hostView?: (id: string) => McpServerView["host"];
}

export class McpManager implements IMcp {
  private readonly conns = new Map<string, Conn>();
  private authAbort: AbortController | null = null;
  private readonly oauthStore: OAuthStateStore;
  private closed = false;

  constructor(private readonly deps: McpManagerDeps) {
    this.oauthStore = {
      get: (serverId) => structuredClone(this.mcpData().oauth[serverId] ?? {}),
      update: (serverId, mutator) =>
        this.deps.secrets.update((data) => {
          if (!data.mcp) return;
          if (!data.mcp.servers.some((s) => s.id === serverId)) return;
          const state: McpOAuthState = data.mcp.oauth[serverId] ?? {};
          mutator(state);
          if (Object.keys(state).length > 0) data.mcp.oauth[serverId] = state;
          else delete data.mcp.oauth[serverId];
        }),
    };
    this.sync();
  }

  /** Conecta en segundo plano los servidores activos poco después de arrancar. */
  startBackground(): void {
    setTimeout(() => {
      if (this.closed) return;
      for (const conn of this.conns.values()) {
        if (conn.config.enabled) void this.ensureConnected(conn);
      }
    }, BACKGROUND_START_MS);
  }

  // ---------- Ajustes ----------

  views(): McpServerView[] {
    const servers = this.mcpData().servers;
    const prefixes = assignPrefixes(servers);
    const oauth = this.mcpData().oauth;
    return servers.map((config): McpServerView => {
      const conn = this.conns.get(config.id);
      const view: McpServerView = {
        id: config.id,
        name: config.name,
        prefix: prefixes.get(config.id) ?? "",
        transport: config.transport,
        envKeys: Object.keys(config.env ?? {}),
        headerKeys: Object.keys(config.headers ?? {}),
        enabled: config.enabled,
        approval: config.approval,
        status: conn?.status ?? "off",
        signedIn: Boolean(oauth[config.id]?.tokens),
        tools: (conn?.tools ?? []).map((t) => ({
          name: t.name,
          ...(t.title || t.annotations?.title ? { title: t.title ?? t.annotations?.title } : {}),
          ...(t.description ? { description: t.description } : {}),
          readOnly: t.annotations?.readOnlyHint === true,
        })),
        onHost: config.onHost === true,
      };
      const host = config.onHost ? this.deps.hostView?.(config.id) : undefined;
      if (host) view.host = host;
      if (config.url) view.url = config.url;
      if (config.command) view.command = config.command;
      if (config.args) view.args = [...config.args];
      if (config.cwd) view.cwd = config.cwd;
      if (conn?.error) view.error = conn.error;
      return view;
    });
  }

  async save(input: unknown): Promise<McpServerView[]> {
    const id = isRecord(input) && typeof input.id === "string" && input.id !== "" ? input.id : undefined;
    const data = this.mcpData();
    const existing = id === undefined ? undefined : data.servers.find((s) => s.id === id);
    if (id !== undefined && !existing) throw new Error("Ese servicio ya no existe.");
    if (!existing && data.servers.length >= MAX_MCP_SERVERS) {
      throw new Error(`Puedes conectar como máximo ${MAX_MCP_SERVERS} servicios.`);
    }
    const config = buildServerConfig(input, existing);
    const connectionChanged = !existing || connectionKey(existing) !== connectionKey(config);
    const urlChanged = existing !== undefined && (existing.transport !== config.transport || existing.url !== config.url);

    await this.deps.secrets.update((d) => {
      const mcp: McpSecrets = d.mcp ?? { servers: [], oauth: {} };
      const index = mcp.servers.findIndex((s) => s.id === config.id);
      if (index >= 0) mcp.servers[index] = config;
      else mcp.servers.push(config);
      // Otra dirección: la sesión del servidor anterior no sirve.
      if (urlChanged) delete mcp.oauth[config.id];
      d.mcp = mcp;
    });

    if (connectionChanged || !config.enabled) await this.disconnect(config.id);
    this.sync();
    const conn = this.conns.get(config.id);
    if (conn && config.enabled && connectionChanged) void this.ensureConnected(conn);
    this.changed();
    return this.views();
  }

  async remove(id: string): Promise<McpServerView[]> {
    await this.disconnect(id);
    await this.deps.secrets.update((d) => {
      if (!d.mcp) return;
      d.mcp.servers = d.mcp.servers.filter((s) => s.id !== id);
      delete d.mcp.oauth[id];
      if (d.mcp.servers.length === 0) delete d.mcp;
    });
    this.sync();
    this.changed();
    return this.views();
  }

  async setEnabled(id: string, enabled: boolean): Promise<McpServerView[]> {
    const config = this.mcpData().servers.find((s) => s.id === id);
    if (!config) throw new Error("Ese servicio ya no existe.");
    await this.deps.secrets.update((d) => {
      const server = d.mcp?.servers.find((s) => s.id === id);
      if (server) server.enabled = enabled;
    });
    this.sync();
    const conn = this.conns.get(id);
    if (!enabled) await this.disconnect(id);
    else if (conn) void this.ensureConnected(conn);
    this.changed();
    return this.views();
  }

  /** «Conectar»: reconecta y, si el servicio pide iniciar sesión, abre el navegador y espera. */
  async connect(id: string): Promise<McpServerView[]> {
    if (!this.mcpData().servers.some((s) => s.id === id)) throw new Error("Ese servicio ya no existe.");
    if (!this.mcpData().servers.find((s) => s.id === id)?.enabled) await this.setEnabled(id, true);
    await this.disconnect(id);
    const conn = this.conns.get(id);
    if (!conn) throw new Error("Ese servicio ya no existe.");
    await this.ensureConnected(conn);
    if (conn.status === "needs_auth" && conn.config.transport === "http") await this.authorize(conn);
    return this.views();
  }

  async signOut(id: string): Promise<McpServerView[]> {
    await this.disconnect(id);
    await this.deps.secrets.update((d) => {
      if (d.mcp) delete d.mcp.oauth[id];
    });
    const conn = this.conns.get(id);
    if (conn) this.setStatus(conn, "off");
    return this.views();
  }

  cancelAuth(): void {
    this.authAbort?.abort();
  }

  /** Copia del servidor guardado, o undefined si no existe. */
  config(id: string): McpServerConfig | undefined {
    const found = this.mcpData().servers.find((s) => s.id === id);
    return found ? structuredClone(found) : undefined;
  }

  /** Copia de la sesión OAuth guardada del servidor, si la hay. */
  oauthState(id: string): McpOAuthState | undefined {
    const state = this.mcpData().oauth[id];
    return state ? structuredClone(state) : undefined;
  }

  /** Marca si el servidor está copiado al Lemo Host (no cambia la conexión de este equipo). */
  async setOnHost(id: string, onHost: boolean): Promise<McpServerView[]> {
    await this.deps.secrets.update((d) => {
      const server = d.mcp?.servers.find((s) => s.id === id);
      if (!server) return;
      if (onHost) server.onHost = true;
      else delete server.onHost;
    });
    this.sync();
    this.changed();
    return this.views();
  }

  /** Tras cambiar los secretos desde fuera (el host): reconecta ese servidor con lo guardado. */
  async reload(id: string): Promise<void> {
    await this.disconnect(id);
    this.sync();
    const conn = this.conns.get(id);
    if (conn?.config.enabled) void this.ensureConnected(conn);
    this.changed();
  }

  /** Vuelve a publicar la lista (p. ej. al cambiar el estado conocido del host). */
  refreshViews(): void {
    this.changed();
  }

  /** Al salir de Lemo: cierra todas las conexiones (y los programas de los servidores stdio). */
  async closeAll(): Promise<void> {
    this.closed = true;
    this.authAbort?.abort();
    await Promise.all([...this.conns.keys()].map((id) => this.disconnect(id)));
  }

  // ---------- Motores ----------

  /**
   * Herramientas para una conversación nueva: conecta los servidores activos (espera como mucho
   * PREPARE_WAIT_MS), actualiza su lista de herramientas y la congela para esa conversación.
   * null si no hay ningún servicio conectado.
   */
  async toolset(requestApproval?: RequestApproval): Promise<McpToolset | null> {
    this.sync();
    const active = [...this.conns.values()].filter((c) => c.config.enabled);
    if (active.length === 0) return null;
    const ready = Promise.allSettled(
      active.map(async (conn) => {
        if (conn.client && conn.status === "connected") await this.refreshTools(conn);
        else await this.ensureConnected(conn);
      }),
    );
    await Promise.race([ready, delay(PREPARE_WAIT_MS)]);

    const prefixes = assignPrefixes(this.mcpData().servers);
    const servers = active
      .filter((c) => c.status === "connected" && c.tools.length > 0)
      .map((c) => ({ id: c.config.id, name: c.config.name, prefix: prefixes.get(c.config.id) ?? "mcp", tools: c.tools }));
    const failed = active.filter((c) => c.status !== "connected").map((c) => c.config.name);
    if (servers.length === 0 && failed.length === 0) return null;
    return buildToolset(servers, failed, {
      call: (serverId, tool, args, signal) => this.callTool(serverId, tool, args, signal),
      policy: (serverId) => this.mcpData().servers.find((s) => s.id === serverId && s.enabled)?.approval ?? null,
      requestApproval: requestApproval ?? this.deps.requestApproval,
    });
  }

  // ---------- Conexiones ----------

  private async callTool(
    serverId: string,
    tool: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<unknown> {
    const conn = this.conns.get(serverId);
    if (!conn || !conn.config.enabled) throw new Error("Ese servicio ya no está activo en Ajustes.");
    if (!conn.client) await this.ensureConnected(conn);
    const client = conn.client;
    if (!client) throw new Error(conn.error ?? "No pude conectar con el servicio.");
    return client.callTool({ name: tool, arguments: args }, undefined, {
      signal,
      timeout: 120_000,
      resetTimeoutOnProgress: true,
      maxTotalTimeout: 10 * 60_000,
    });
  }

  /** Conecta si no lo está (sin abrir el navegador). Nunca lanza: el resultado queda en conn.status. */
  private ensureConnected(conn: Conn): Promise<void> {
    if (conn.client && conn.status === "connected") return Promise.resolve();
    if (conn.connecting) return conn.connecting;
    const gen = conn.gen;
    const run = async (): Promise<void> => {
      this.setStatus(conn, "connecting");
      conn.stderr = [];
      const provider =
        conn.config.transport === "http" ? new LemoOAuthProvider(conn.config.id, this.oauthStore) : undefined;
      try {
        const client = await this.open(conn, provider);
        if (this.conns.get(conn.config.id) !== conn || conn.gen !== gen || !conn.config.enabled || this.closed) {
          await client.close().catch(() => undefined);
          return;
        }
        this.adopt(conn, client);
        await this.refreshTools(conn);
        this.setStatus(conn, "connected");
      } catch (err) {
        if (conn.gen !== gen) return;
        if (err instanceof UnauthorizedError || provider?.needsInteractiveAuth) {
          this.setStatus(conn, "needs_auth", "Este servicio pide iniciar sesión: pulsa «Conectar».");
        } else {
          this.setStatus(conn, "error", describeError(err, conn));
        }
      }
    };
    const promise = run().finally(() => {
      if (conn.connecting === promise) conn.connecting = null;
    });
    conn.connecting = promise;
    return promise;
  }

  /** Abre un cliente con el transporte del servidor. http: Streamable HTTP y, si no responde así, SSE. */
  private async open(conn: Conn, provider: LemoOAuthProvider | undefined, used?: { transport?: Transport }): Promise<Client> {
    const config = conn.config;
    if (config.transport === "stdio") {
      const transport = new StdioClientTransport({
        command: config.command ?? "",
        args: config.args ?? [],
        env: config.env,
        cwd: config.cwd,
        stderr: "pipe",
      });
      transport.stderr?.on("data", (chunk: Buffer | string) => {
        const lines = String(chunk).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        conn.stderr.push(...lines);
        if (conn.stderr.length > STDERR_LINES) conn.stderr.splice(0, conn.stderr.length - STDERR_LINES);
      });
      return this.connectClient(transport);
    }

    const url = new URL(config.url ?? "");
    const requestInit: RequestInit | undefined = config.headers ? { headers: { ...config.headers } } : undefined;
    const streamable = new StreamableHTTPClientTransport(url, { authProvider: provider, requestInit });
    if (used) used.transport = streamable;
    try {
      return await this.connectClient(streamable);
    } catch (err) {
      if (err instanceof UnauthorizedError || provider?.needsInteractiveAuth || !isProtocolMismatch(err)) throw err;
    }
    // Servidores antiguos (HTTP+SSE).
    const sse = new SSEClientTransport(url, { authProvider: provider, requestInit });
    if (used) used.transport = sse;
    return this.connectClient(sse);
  }

  private async connectClient(transport: Transport): Promise<Client> {
    const client = new Client({ name: "Lemo", version: this.deps.clientVersion }, { capabilities: {} });
    try {
      await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
    } catch (err) {
      await client.close().catch(() => undefined);
      throw err;
    }
    return client;
  }

  private adopt(conn: Conn, client: Client): void {
    conn.client = client;
    client.onclose = () => {
      if (conn.client !== client) return;
      conn.client = null;
      if (conn.status === "connected") {
        const last = conn.stderr[conn.stderr.length - 1];
        this.setStatus(conn, "off", last ? `Se cerró la conexión: ${truncate(last, 200)}` : undefined);
      }
    };
  }

  private async refreshTools(conn: Conn): Promise<void> {
    const client = conn.client;
    if (!client) return;
    const tools: Tool[] = [];
    let cursor: string | undefined;
    try {
      for (let page = 0; page < 10; page++) {
        const res = await client.listTools(cursor ? { cursor } : undefined, { timeout: LIST_TIMEOUT_MS });
        tools.push(...res.tools);
        cursor = res.nextCursor;
        if (!cursor) break;
      }
      conn.tools = tools;
    } catch (err) {
      // Si ya teníamos lista, se sigue con ella; si no, el servidor no sirve.
      if (conn.tools.length === 0) throw err;
    }
  }

  /** Inicio de sesión OAuth interactivo: servidor local, navegador, código y reconexión. */
  private async authorize(conn: Conn): Promise<void> {
    this.authAbort?.abort();
    const controller = new AbortController();
    this.authAbort = controller;
    let loop: Awaited<ReturnType<typeof startLoopback>> | null = null;
    try {
      loop = await startLoopback({
        hosts: ["127.0.0.1"],
        preferredPort: MCP_CALLBACK_PORT,
        path: MCP_CALLBACK_PATH,
        signal: controller.signal,
        timeoutMs: LOGIN_TIMEOUT_MS,
      });
      this.setStatus(conn, "authorizing", "Termina el inicio de sesión en el navegador.");
      const state = randomToken();
      const provider = new LemoOAuthProvider(conn.config.id, this.oauthStore, {
        redirectUrl: callbackUrl(loop.port),
        state,
        open: (url) => {
          this.deps.openExternal(url.toString()).catch(() => undefined);
        },
      });
      const used: { transport?: Transport } = {};
      try {
        // Puede que ya hubiera sesión válida (o que el servidor no pida nada).
        const client = await this.open(conn, provider, used);
        this.adopt(conn, client);
        await this.refreshTools(conn);
        this.setStatus(conn, "connected");
        return;
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) throw err;
      }
      const params = await loop.waitForCallback();
      const error = params.get("error");
      if (error) {
        throw new Error(`El servicio no concedió el acceso (${params.get("error_description") ?? error}).`);
      }
      if (params.get("state") !== state) throw new Error("La respuesta no coincide con este inicio de sesión. Inténtalo de nuevo.");
      const code = params.get("code");
      if (!code) throw new Error("El servicio no devolvió el código de acceso.");
      const transport = used.transport as StreamableHTTPClientTransport | SSEClientTransport | undefined;
      if (!transport) throw new Error("No pude completar el inicio de sesión.");
      await transport.finishAuth(code);
      await transport.close().catch(() => undefined);
      this.setStatus(conn, "off");
      await this.ensureConnected(conn);
    } catch (err) {
      const message = controller.signal.aborted ? "Inicio de sesión cancelado." : describeError(err, conn);
      this.setStatus(conn, "error", message);
    } finally {
      loop?.close();
      if (this.authAbort === controller) this.authAbort = null;
    }
  }

  private async disconnect(id: string): Promise<void> {
    const conn = this.conns.get(id);
    if (!conn) return;
    const client = conn.client;
    conn.gen++;
    conn.client = null;
    conn.connecting = null;
    conn.tools = [];
    if (client) await client.close().catch(() => undefined);
    if (conn.status !== "off") this.setStatus(conn, "off");
  }

  // ---------- Estado ----------

  private mcpData(): McpSecrets {
    return this.deps.secrets.get().mcp ?? { servers: [], oauth: {} };
  }

  /** Alinea las conexiones con los servidores guardados. */
  private sync(): void {
    const servers = this.mcpData().servers;
    const ids = new Set(servers.map((s) => s.id));
    for (const [id, conn] of this.conns) {
      if (!ids.has(id)) {
        conn.client?.close().catch(() => undefined);
        this.conns.delete(id);
      }
    }
    for (const config of servers) {
      const conn = this.conns.get(config.id);
      if (conn) conn.config = config;
      else this.conns.set(config.id, { config, status: "off", client: null, tools: [], connecting: null, stderr: [], gen: 0 });
    }
  }

  private setStatus(conn: Conn, status: McpStatus, error?: string): void {
    conn.status = status;
    conn.error = error;
    if (status !== "connected" && !conn.client) conn.tools = [];
    this.changed();
  }

  private changed(): void {
    try {
      this.deps.onChange(this.views());
    } catch {
      // La interfaz no debe romper el gestor.
    }
  }
}

// ---------------------------------------------------------------------------

/** Lo que obliga a reconectar si cambia (no el nombre ni los permisos). */
function connectionKey(c: McpServerConfig): string {
  return JSON.stringify([c.transport, c.url, c.headers, c.command, c.args, c.cwd, c.env]);
}

/** El servidor no habla Streamable HTTP (respuestas 4xx de un servidor SSE antiguo). */
function isProtocolMismatch(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === 404 || code === 405 || code === 400;
}

function describeError(err: unknown, conn: Conn): string {
  const code = (err as { code?: unknown } | null)?.code;
  const message = err instanceof Error ? err.message : String(err);
  const stderr = conn.stderr.join(" ");
  if (code === "ENOENT" || /no se reconoce como un comando|is not recognized as an internal|command not found/i.test(stderr)) {
    return `No encontré el programa «${conn.config.command ?? ""}». Revisa que esté instalado y en el PATH (por ejemplo Node.js para npx).`;
  }
  if (conn.config.transport === "stdio" && /Connection closed/i.test(message)) {
    const tail = conn.stderr.slice(-2).join(" ");
    return tail ? `El programa del servidor se cerró al arrancar: ${truncate(tail, 240)}` : "El programa del servidor se cerró al arrancar.";
  }
  if (code === "ECONNREFUSED") return "El servidor no responde en esa dirección.";
  if (code === "ENOTFOUND") return "No encuentro esa dirección. Revisa la URL y la conexión a internet.";
  if (code === 401 || code === 403) return "El servicio rechazó el acceso. Revisa la clave o vuelve a iniciar sesión.";
  if (/timed? ?out/i.test(message)) return "El servidor tardó demasiado en responder.";
  const last = conn.stderr[conn.stderr.length - 1];
  const base = truncate(message, 240) || "No pude conectar.";
  return last && !base.includes(last) ? `${base} (${truncate(last, 200)})` : base;
}

function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref?.());
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
