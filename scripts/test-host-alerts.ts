// Pruebas de los avisos del portátil: parser SSE, cursor de sobres, deduplicación, antigüedad y
// reintentos (puro), y el flujo SSE del cliente contra un servidor TLS local con certificado fijado.
// No forman parte del paquete: las ejecuta scripts/test-host-alerts.mjs.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EnvelopeCursor,
  RETRY_MAX_MS,
  RETRY_MIN_MS,
  RecentIds,
  SseParser,
  clipText,
  isOlderThan,
  nextRetryDelay,
  parseAgentEnvelope,
  parseHttpDate,
} from "../src/main/host/event-stream";
import { HostApiError, HostAuthError, HostClient } from "../src/main/host/client";

let passed = 0;
const failures: string[] = [];

async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed++;
  } catch (err) {
    failures.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ---------- Parser SSE ----------

await test("SSE: un bloque con id y data", () => {
  const p = new SseParser();
  const blocks = p.push('id: 7\ndata: {"seq":7}\n\n');
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].id, "7");
  assert.equal(blocks[0].data, '{"seq":7}');
});

await test("SSE: comentarios y bloques sin data se ignoran", () => {
  const p = new SseParser();
  assert.deepEqual(p.push(": conectado\n\n: ping\n\nevent: x\n\n"), []);
});

await test("SSE: varias líneas data se unen con salto de línea", () => {
  const p = new SseParser();
  const blocks = p.push("data: uno\ndata: dos\n\n");
  assert.equal(blocks[0].data, "uno\ndos");
});

await test("SSE: trozos cortados en mitad de línea y de CRLF", () => {
  const p = new SseParser();
  const all: string[] = [];
  for (const piece of ['data: {"a"', ':1}\r', "\n\r", "\ndata: 2\n", "\n"]) {
    for (const b of p.push(piece)) all.push(b.data);
  }
  assert.deepEqual(all, ['{"a":1}', "2"]);
});

await test("SSE: el espacio tras los dos puntos se quita una sola vez", () => {
  const p = new SseParser();
  assert.equal(p.push("data:  x\n\n")[0].data, " x");
});

await test("parseAgentEnvelope: sobre válido", () => {
  const env = parseAgentEnvelope(
    JSON.stringify({ seq: 3, epoch: "e1", sessionId: "s", at: 1000, event: { type: "notification", id: "n", title: "t", text: "x" } }),
  );
  assert.ok(env);
  assert.equal(env.seq, 3);
  assert.equal(env.event.type, "notification");
});

await test("parseAgentEnvelope: rechaza formas incorrectas", () => {
  const base = { seq: 1, epoch: "e", sessionId: "", at: 1, event: { type: "resync" } };
  assert.equal(parseAgentEnvelope("no es json"), undefined);
  assert.equal(parseAgentEnvelope(JSON.stringify({ ...base, seq: 0 })), undefined);
  assert.equal(parseAgentEnvelope(JSON.stringify({ ...base, seq: 1.5 })), undefined);
  assert.equal(parseAgentEnvelope(JSON.stringify({ ...base, epoch: undefined })), undefined);
  assert.equal(parseAgentEnvelope(JSON.stringify({ ...base, event: {} })), undefined);
  assert.equal(parseAgentEnvelope(JSON.stringify([base])), undefined);
});

// ---------- Cursor ----------

await test("cursor: primer sobre fresco, repetido duplicado, mayor fresco", () => {
  const c = new EnvelopeCursor();
  assert.equal(c.accept({ seq: 5, epoch: "a" }), "fresh");
  assert.equal(c.accept({ seq: 5, epoch: "a" }), "duplicate");
  assert.equal(c.accept({ seq: 4, epoch: "a" }), "duplicate");
  assert.equal(c.accept({ seq: 6, epoch: "a" }), "fresh");
});

await test("cursor: cambio de epoch reinicia y avisa", () => {
  const c = new EnvelopeCursor();
  c.accept({ seq: 50, epoch: "a" });
  assert.equal(c.accept({ seq: 2, epoch: "b" }), "epoch");
  assert.deepEqual(c.query(), { after: 2, epoch: "b" });
});

await test("cursor: sin sobres no manda after; con sobres manda after y epoch juntos", () => {
  const c = new EnvelopeCursor();
  assert.deepEqual(c.query(), {});
  c.accept({ seq: 9, epoch: "x" });
  assert.deepEqual(c.query(), { after: 9, epoch: "x" });
  c.reset();
  assert.deepEqual(c.query(), {});
});

// ---------- Dedupe, antigüedad, reintentos, textos ----------

await test("RecentIds: no repite y olvida el más antiguo al pasar del tope", () => {
  const r = new RecentIds(2);
  assert.equal(r.add("a"), true);
  assert.equal(r.add("a"), false);
  assert.equal(r.add("b"), true);
  assert.equal(r.add("c"), true);
  assert.equal(r.has("a"), false);
  assert.equal(r.has("b"), true);
  assert.equal(r.size, 2);
});

await test("isOlderThan: el límite exacto no es viejo", () => {
  assert.equal(isOlderThan(0, 120_000, 120_000), false);
  assert.equal(isOlderThan(0, 120_001, 120_000), true);
  assert.equal(isOlderThan(200_000, 120_000, 120_000), false);
});

await test("nextRetryDelay: 2 s, 4 s, … hasta 60 s", () => {
  assert.equal(nextRetryDelay(0), RETRY_MIN_MS);
  assert.equal(nextRetryDelay(RETRY_MIN_MS), 4_000);
  assert.equal(nextRetryDelay(32_000), RETRY_MAX_MS);
  assert.equal(nextRetryDelay(RETRY_MAX_MS), RETRY_MAX_MS);
});

await test("parseHttpDate: cabecera Date válida y no válida", () => {
  assert.equal(parseHttpDate("Tue, 15 Nov 1994 08:12:31 GMT"), Date.UTC(1994, 10, 15, 8, 12, 31));
  assert.equal(parseHttpDate(undefined), undefined);
  assert.equal(parseHttpDate("basura"), undefined);
});

await test("clipText: recorta con puntos suspensivos y respeta el tope", () => {
  assert.equal(clipText("  hola  ", 10), "hola");
  const cut = clipText("a".repeat(300), 250);
  assert.equal(cut.length, 250);
  assert.ok(cut.endsWith("…"));
});

// ---------- Cliente contra un servidor TLS local (certificado fijado) ----------

const openssl = spawnSync("openssl", ["version"], { encoding: "utf8" });
if (openssl.status !== 0) {
  console.log("Aviso: openssl no está disponible; se omiten las pruebas del flujo TLS.");
} else {
  await runTlsTests();
}

async function runTlsTests(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "lemo-test-alerts-"));
  try {
    const keyFile = join(dir, "key.pem");
    const certFile = join(dir, "cert.pem");
    const made = spawnSync(
      "openssl",
      ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyFile, "-out", certFile, "-days", "1", "-subj", "/CN=localhost"],
      { encoding: "utf8" },
    );
    assert.equal(made.status, 0, "no pude crear el certificado de prueba");
    const key = readFileSync(keyFile);
    const certPem = readFileSync(certFile, "utf8");
    const fingerprint256 = new crypto.X509Certificate(certPem).fingerprint256;

    // Comportamiento del servidor según la ruta y el token.
    let lastUrl = "";
    let mode: "stream" | "hang" | "notfound" | "unauthorized" = "stream";
    const server = https.createServer({ key, cert: certPem }, (req, res) => {
      lastUrl = req.url ?? "";
      const auth = req.headers.authorization;
      if (auth !== "Bearer tok") {
        res.writeHead(401, { "content-type": "application/json" });
        res.end('{"error":"unauthorized","message":"No autorizado."}');
        return;
      }
      if (mode === "notfound") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end('{"error":"not_found"}');
        return;
      }
      if (mode === "unauthorized") {
        res.writeHead(401, { "content-type": "application/json" });
        res.end('{"error":"unauthorized"}');
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
      res.write(": conectado\n\n");
      const env = (seq: number): string =>
        JSON.stringify({ seq, epoch: "ep", sessionId: "s1", at: Date.now(), event: { type: "notification", id: `n${seq}`, title: "T", text: "x" } });
      // Un sobre partido en dos trozos, y otro completo.
      const first = `id: 1\ndata: ${env(1)}\n\n`;
      res.write(first.slice(0, 30));
      setTimeout(() => {
        res.write(`${first.slice(30)}: ping\n\nid: 2\ndata: ${env(2)}\n\n`);
        if (mode === "stream") res.end();
      }, 20);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as { port: number }).port;
    const pairing = {
      address: "127.0.0.1",
      port,
      hostId: "h",
      hostName: "prueba",
      deviceId: "d",
      token: "tok",
      certPem,
      fingerprint256,
    };

    await test("TLS: flujo completo con cabecera Date, trozos y sobres", async () => {
      mode = "stream";
      const client = new HostClient(pairing);
      const seqs: number[] = [];
      let openedAt: number | undefined = -1;
      await client.streamAgentEvents({}, {
        onOpen: (hostNow) => {
          openedAt = hostNow;
        },
        onEnvelope: (e) => seqs.push(e.seq),
      }, new AbortController().signal);
      assert.deepEqual(seqs, [1, 2]);
      assert.equal(lastUrl, "/v1/agent/events");
      assert.ok(typeof openedAt === "number" && Math.abs(openedAt - Date.now()) < 60_000, "hora del host lejos del reloj local");
    });

    await test("TLS: envía after y epoch juntos", async () => {
      mode = "stream";
      const client = new HostClient(pairing);
      await client.streamAgentEvents({ after: 7, epoch: "ep" }, { onOpen: () => undefined, onEnvelope: () => undefined }, new AbortController().signal);
      assert.equal(lastUrl, "/v1/agent/events?after=7&epoch=ep");
    });

    await test("TLS: 404 se traduce a HostApiError con status 404", async () => {
      mode = "notfound";
      const client = new HostClient(pairing);
      await assert.rejects(
        client.streamAgentEvents({}, { onOpen: () => undefined, onEnvelope: () => undefined }, new AbortController().signal),
        (err: unknown) => err instanceof HostApiError && err.status === 404,
      );
    });

    await test("TLS: 401 se traduce a HostAuthError", async () => {
      mode = "unauthorized";
      const client = new HostClient({ ...pairing, token: "otro" });
      await assert.rejects(
        client.streamAgentEvents({}, { onOpen: () => undefined, onEnvelope: () => undefined }, new AbortController().signal),
        (err: unknown) => err instanceof HostAuthError,
      );
    });

    await test("TLS: cancelar con signal corta el flujo", async () => {
      mode = "hang";
      const client = new HostClient(pairing);
      const controller = new AbortController();
      const run = client.streamAgentEvents({}, { onOpen: () => undefined, onEnvelope: () => undefined }, controller.signal);
      setTimeout(() => controller.abort(), 150);
      await assert.rejects(run, (err: unknown) => err instanceof Error && err.name === "HostAbortedError");
    });

    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(`Pruebas de avisos del portátil: ${passed} correctas, ${failures.length} fallidas.`);
for (const f of failures) console.log(`  FALLO ${f}`);
process.exitCode = failures.length === 0 ? 0 : 1;
