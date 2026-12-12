// Pruebas de los servicios conectados (MCP) del cerebro del host (src/host/brain/mcp.ts) contra un
// servidor MCP local de prueba. Las ejecuta scripts/test-host-mcp.mjs (npm no lo usa).
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { HostMcp } from "../src/host/brain/mcp";
import { openJson } from "../src/host/storage";

const KEY_HEADER = "x-test-key";
const SECRET = "clave-de-prueba";

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      resolve(text ? JSON.parse(text) : undefined);
    });
    req.on("error", reject);
  });
}

/** Servidor MCP sin estado con una herramienta de solo lectura; exige la cabecera de clave. */
async function startServer(): Promise<{ url: string; close: () => void }> {
  const http = createServer(async (req, res) => {
    if (req.headers[KEY_HEADER] !== SECRET) {
      res.writeHead(403).end();
      return;
    }
    const body = req.method === "POST" ? await readBody(req) : undefined;
    const server = new McpServer({ name: "prueba", version: "1.0.0" });
    server.registerTool(
      "citas_de_hoy",
      { description: "Lista las citas de hoy", annotations: { readOnlyHint: true } },
      async () => ({ content: [{ type: "text", text: "2 citas: 10:00 y 16:30" }] }),
    );
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  const { port } = http.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/mcp`, close: () => http.close() };
}

async function waitFor(check: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("Tiempo de espera agotado.");
    await new Promise((r) => setTimeout(r, 50));
  }
}

const dir = mkdtempSync(join(tmpdir(), "lemo-test-host-mcp-"));
const file = join(dir, "mcp.json");
const key = randomBytes(32);
const logs: string[] = [];
const srv = await startServer();
let hostMcp: HostMcp | null = null;
try {
  hostMcp = new HostMcp({ file, key, log: (m) => logs.push(m), clientVersion: "test" });
  assert.deepEqual(hostMcp.status().servers, []);

  // Alta con cabecera: conecta en segundo plano y ofrece las herramientas a las conversaciones.
  const server = {
    id: "abc123",
    name: "Famii Web",
    transport: "http" as const,
    url: srv.url,
    headers: { [KEY_HEADER]: SECRET },
    enabled: true,
    approval: "writes" as const,
  };
  await hostMcp.put({ server, oauth: null });
  const mcp = hostMcp;
  await waitFor(() => mcp.status().servers[0]?.status === "connected");
  assert.equal(mcp.status().servers[0]?.tools, 1);

  const toolset = await mcp.toolset(() => Promise.resolve(false));
  assert.ok(toolset);
  const tool = toolset.tools.find((t) => t.name.endsWith("citas_de_hoy"));
  assert.ok(tool, "falta la herramienta en el toolset");
  assert.equal(tool.name, "famii_web__citas_de_hoy");
  const result = await toolset.run(tool.name, {}, new AbortController().signal, new Set());
  assert.match(JSON.stringify(result), /10:00 y 16:30/);

  // Guardado cifrado: sin la clave en claro en el fichero.
  const raw = readFileSync(file, "utf8");
  assert.ok(!raw.includes(SECRET), "la clave aparece en claro en mcp.json");
  const opened = openJson(key, raw) as { servers: Array<{ id: string }> };
  assert.equal(opened.servers[0]?.id, "abc123");

  // La sesión OAuth se conserva si no se envía, y se borra si cambia la URL.
  await mcp.put({ server, oauth: { tokens: { access_token: "t", token_type: "Bearer" } } });
  await mcp.put({ server: { ...server, name: "Famii" } });
  assert.equal(mcp.status().servers[0]?.signedIn, true);
  assert.equal(mcp.status().servers[0]?.name, "Famii");
  await mcp.put({ server: { ...server, url: `${srv.url}/otra` } });
  assert.equal(mcp.status().servers[0]?.signedIn, false);
  await mcp.put({ server });

  // Datos no válidos.
  await assert.rejects(mcp.put({ server: { ...server, url: "ftp://x" } }), /no son válidos/);
  await assert.rejects(mcp.put({}), /Falta el servidor/);

  // Al reiniciar el servicio se carga lo guardado.
  await mcp.closeAll();
  hostMcp = new HostMcp({ file, key, log: (m) => logs.push(m), clientVersion: "test" });
  const again = hostMcp;
  assert.equal(again.status().servers.length, 1);
  await waitFor(() => again.status().servers[0]?.status === "connected");

  // Quitar.
  await again.remove("abc123");
  assert.deepEqual(again.status().servers, []);
  assert.ok(!logs.some((l) => l.includes(SECRET)), "un registro contiene la clave");
  console.log("test-host-mcp: OK");
} finally {
  await hostMcp?.closeAll();
  srv.close();
  rmSync(dir, { recursive: true, force: true });
}
