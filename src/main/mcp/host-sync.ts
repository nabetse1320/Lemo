// Copia de servicios conectados (MCP) al Lemo Host, para que las tareas programadas (y las
// conversaciones del móvil) usen las mismas herramientas. Solo a petición del usuario, servicio a
// servicio. Los servicios con inicio de sesión OAuth reciben una sesión PROPIA del host: se inicia
// aquí, en el navegador de este PC, con un almacén en memoria, y se envía al host. No se comparte la
// de este PC porque los refresh tokens rotan (uno de los dos se quedaría sin sesión).
import type { BrainMcpStatus } from "../../shared/host-protocol";
import type { McpServerView, ProviderAuthState } from "../../shared/types";
import type { ISecretStore, SecretsData } from "../auth/types";
import type { HostClient } from "../host/client";
import { hostServerOf, type McpOAuthState } from "./config";
import { McpManager } from "./manager";

type HostView = NonNullable<McpServerView["host"]>;

export interface McpHostSyncDeps {
  mcp: () => McpManager;
  /** Cliente del host emparejado (null si no hay). */
  client: () => HostClient | null;
  openExternal: (url: string) => Promise<void>;
  clientVersion: string;
}

function memoryStore(seed: SecretsData): ISecretStore {
  let data = structuredClone(seed);
  return {
    get: () => structuredClone(data),
    update: async (mutator) => {
      const next = structuredClone(data);
      mutator(next);
      data = next;
    },
    authState: (): ProviderAuthState => ({ hasKey: false, keyFromOAuth: false, connected: false }),
  };
}

function label(err: unknown): string {
  return err instanceof Error ? err.message : "error desconocido";
}

export class McpHostSync {
  private states = new Map<string, HostView>();
  private login: McpManager | null = null;

  constructor(private readonly deps: McpHostSyncDeps) {}

  /** Estado conocido en el host (McpManagerDeps.hostView). */
  hostView(id: string): HostView | undefined {
    return this.states.get(id);
  }

  /**
   * Copia el servicio al host. Con URL, primero conecta desde aquí con un almacén aparte: si el
   * servicio pide iniciar sesión, abre el navegador y esa sesión es la que se envía al host.
   */
  async enable(id: string): Promise<void> {
    const client = this.requireClient();
    const config = this.deps.mcp().config(id);
    if (!config) throw new Error("Ese servicio ya no existe.");
    const server = hostServerOf(config);
    let oauth: McpOAuthState | undefined;
    if (server.transport === "http") {
      this.login?.cancelAuth();
      const temp = new McpManager({
        secrets: memoryStore({ apiKeys: {}, oauthKeys: {}, mcp: { servers: [{ ...server, enabled: true }], oauth: {} } }),
        requestApproval: () => Promise.resolve(false),
        openExternal: this.deps.openExternal,
        onChange: () => undefined,
        clientVersion: this.deps.clientVersion,
      });
      this.login = temp;
      try {
        const view = (await temp.connect(id)).find((v) => v.id === id);
        if (view?.status !== "connected") {
          throw new Error(view?.error ?? "No pude conectar con el servicio para el portátil.");
        }
        oauth = temp.oauthState(id);
      } finally {
        if (this.login === temp) this.login = null;
        await temp.closeAll();
      }
    }
    const status = await client.putBrainMcp({ server, oauth: oauth?.tokens ? (oauth as Record<string, unknown>) : null });
    await this.deps.mcp().setOnHost(id, true);
    this.apply(status);
    this.refreshSoon();
  }

  /** Lo quita del host (y su sesión allí). */
  async disable(id: string): Promise<void> {
    const client = this.requireClient();
    const status = await client.deleteBrainMcp(id);
    await this.deps.mcp().setOnHost(id, false);
    this.states.delete(id);
    this.apply(status);
  }

  /** Tras cambiarlo aquí (nombre, URL, permisos, activo): envía la configuración nueva. Nunca lanza. */
  async push(id: string): Promise<void> {
    const config = this.deps.mcp().config(id);
    const client = this.deps.client();
    if (!config?.onHost || !client) return;
    try {
      this.apply(await client.putBrainMcp({ server: hostServerOf(config) }));
      this.refreshSoon();
    } catch (err) {
      console.warn("No pude actualizar el servicio en el host:", label(err));
    }
  }

  /** Tras quitarlo aquí: lo quita también del host. Nunca lanza. */
  async forget(id: string): Promise<void> {
    this.states.delete(id);
    const client = this.deps.client();
    if (!client) return;
    try {
      this.apply(await client.deleteBrainMcp(id));
    } catch (err) {
      console.warn("No pude quitar el servicio del host:", label(err));
    }
  }

  /** Vuelve a leer el estado del host (al abrir Conectores). Nunca lanza. */
  async refresh(): Promise<void> {
    const client = this.deps.client();
    const onHost = this.deps.mcp().views().some((v) => v.onHost);
    if (!client || !onHost) return;
    try {
      this.apply(await client.brainMcp());
    } catch {
      // Sin host en línea: se queda lo último conocido.
    }
  }

  /** Cancela el inicio de sesión para el host en curso, si lo hay. */
  cancel(): void {
    this.login?.cancelAuth();
  }

  /** El host conecta en segundo plano: se vuelve a mirar poco después. */
  private refreshSoon(): void {
    setTimeout(() => void this.refresh(), 5_000).unref?.();
  }

  private apply(status: BrainMcpStatus): void {
    const next = new Map<string, HostView>();
    for (const s of status.servers) {
      next.set(s.id, { status: s.status, ...(s.error ? { error: s.error } : {}), tools: s.tools });
    }
    this.states = next;
    this.deps.mcp().refreshViews();
  }

  private requireClient(): HostClient {
    const client = this.deps.client();
    if (!client) throw new Error("Primero empareja un Lemo Host en Ajustes.");
    return client;
  }
}
