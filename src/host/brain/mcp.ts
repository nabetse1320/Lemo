// Servicios conectados (MCP) del cerebro del host: los que el usuario copió desde la app de escritorio
// para usarlos en las tareas programadas y en las conversaciones del móvil. Se guardan sellados con la
// clave del almacén en ~/.lemo-host/mcp.json (permisos 0600). Nunca loguea URLs, cabeceras ni tokens.
import { readFileSync } from "node:fs";
import type { BrainMcpPut, BrainMcpStatus } from "../../shared/host-protocol";
import type { ProviderAuthState, RequestApproval } from "../../shared/types";
import type { ISecretStore, SecretsData } from "../../main/auth/types";
import { MAX_MCP_SERVERS, sanitizeMcp, type McpOAuthState, type McpSecrets } from "../../main/mcp/config";
import { McpManager } from "../../main/mcp/manager";
import type { McpToolset } from "../../main/mcp/toolset";
import { openJson, sealJson } from "../storage";
import { SerialQueue, isNotFound, isRecord, writeFileAtomic } from "../util";
import { BrainError } from "./types";

function bad(message: string): BrainError {
  return new BrainError("bad_request", 400, message);
}

/** Almacén ISecretStore que solo guarda `mcp` (lo único que usa McpManager). */
class McpFileStore implements ISecretStore {
  private data: McpSecrets | undefined;
  private readonly queue = new SerialQueue();

  constructor(
    private readonly file: string,
    private readonly key: Buffer,
    private readonly log: (msg: string) => void,
  ) {}

  load(): void {
    let text: string;
    try {
      text = readFileSync(this.file, "utf8");
    } catch (err) {
      if (!isNotFound(err)) this.log("No pude leer mcp.json; el cerebro empieza sin servicios conectados.");
      return;
    }
    try {
      this.data = sanitizeMcp(openJson(this.key, text));
    } catch {
      this.log("mcp.json no es válido; el cerebro empieza sin servicios conectados.");
    }
  }

  get(): SecretsData {
    const out: SecretsData = { apiKeys: {}, oauthKeys: {} };
    if (this.data) out.mcp = structuredClone(this.data);
    return out;
  }

  update(mutator: (data: SecretsData) => void): Promise<void> {
    return this.queue.run(async () => {
      const draft = this.get();
      mutator(draft);
      const next = draft.mcp && draft.mcp.servers.length > 0 ? sanitizeMcp(draft.mcp) : undefined;
      await writeFileAtomic(this.file, sealJson(this.key, next ?? { servers: [], oauth: {} }));
      this.data = next;
    });
  }

  authState(): ProviderAuthState {
    return { hasKey: false, keyFromOAuth: false, connected: false };
  }
}

export class HostMcp {
  private readonly store: McpFileStore;
  private readonly manager: McpManager;

  constructor(opts: { file: string; key: Buffer; log: (msg: string) => void; clientVersion: string }) {
    this.store = new McpFileStore(opts.file, opts.key, opts.log);
    this.store.load();
    this.manager = new McpManager({
      secrets: this.store,
      // Cada conversación pasa su propio requestApproval a toolset(); este no se usa.
      requestApproval: () => Promise.resolve(false),
      // El host no abre navegadores para iniciar sesión: la sesión llega desde la app.
      openExternal: () => Promise.reject(new Error("El host no inicia sesiones por su cuenta.")),
      onChange: () => undefined,
      clientVersion: opts.clientVersion,
    });
    this.manager.startBackground();
  }

  status(): BrainMcpStatus {
    return {
      servers: this.manager.views().map((v) => ({
        id: v.id,
        name: v.name,
        status: v.enabled ? v.status : "off",
        ...(v.error ? { error: v.error } : {}),
        signedIn: v.signedIn,
        tools: v.tools.length,
      })),
    };
  }

  /** Herramientas para una conversación nueva; los permisos se piden en esa conversación. */
  toolset(requestApproval: RequestApproval): Promise<McpToolset | null> {
    return this.manager.toolset(requestApproval);
  }

  /** Alta o cambio de un servidor enviado por la app. Conecta en segundo plano. */
  async put(raw: unknown): Promise<BrainMcpStatus> {
    if (!isRecord(raw) || !isRecord(raw.server)) throw bad("Falta el servidor.");
    const req = raw as unknown as BrainMcpPut;
    const id = typeof req.server.id === "string" ? req.server.id : "";
    if (req.oauth !== undefined && req.oauth !== null && !isRecord(req.oauth)) throw bad("La sesión no es válida.");
    const oauthIn = req.oauth;
    const clean = sanitizeMcp({ servers: [req.server], oauth: isRecord(oauthIn) ? { [id]: oauthIn } : {} });
    const server = clean?.servers[0];
    if (!clean || !server || server.id !== id) throw bad("Los datos del servicio no son válidos.");
    const current = this.store.get().mcp ?? { servers: [], oauth: {} };
    const existing = current.servers.find((s) => s.id === id);
    if (!existing && current.servers.length >= MAX_MCP_SERVERS) {
      throw bad(`El host admite como máximo ${MAX_MCP_SERVERS} servicios.`);
    }
    const urlChanged = existing !== undefined && (existing.transport !== server.transport || existing.url !== server.url);
    const oauth: McpOAuthState | undefined = clean.oauth[id];

    await this.store.update((d) => {
      const mcp: McpSecrets = d.mcp ?? { servers: [], oauth: {} };
      const index = mcp.servers.findIndex((s) => s.id === id);
      if (index >= 0) mcp.servers[index] = server;
      else mcp.servers.push(server);
      if (oauthIn === null || urlChanged) delete mcp.oauth[id];
      if (oauth) mcp.oauth[id] = oauth;
      d.mcp = mcp;
    });
    await this.manager.reload(id);
    return this.status();
  }

  async remove(id: unknown): Promise<BrainMcpStatus> {
    if (typeof id !== "string" || id === "") throw bad("Falta el id del servicio.");
    await this.manager.remove(id);
    return this.status();
  }

  closeAll(): Promise<void> {
    return this.manager.closeAll();
  }
}
