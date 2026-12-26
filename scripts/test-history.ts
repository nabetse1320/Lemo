// Pruebas del historial en Lemo Host: archivos compartidos por conversación (shared-files.ts), búsqueda
// (search.ts) y sus dos rutas, contra el servidor HTTPS real en un puerto libre. Las ejecuta
// scripts/test-history.mjs (npm no lo usa).
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Brain } from "../src/host/brain/brain";
import { DeviceStore } from "../src/host/pairing";
import { searchSessions, snippetOf, fold } from "../src/host/search";
import { startServer } from "../src/host/server";
import { listSessions, parseCursor, summaryOf } from "../src/host/session-list";
import { initHost } from "../src/host/setup";
import { MAX_SHARED_FILES } from "../src/host/shared-files";
import { HostStorage, MAX_SESSIONS } from "../src/host/storage";
import type { Session, SharedFile } from "../src/shared/types";

const home = mkdtempSync(join(tmpdir(), "lemo-history-"));
const session = (id: string, updatedAt: number, texts: string[] = [], title = "Charla"): Session => ({
  id,
  title,
  createdAt: 1,
  updatedAt,
  messageCount: texts.length,
  provider: "custom",
  model: "fake",
  messages: texts.map((text, i) => ({ role: i % 2 ? "assistant" : "user", text, at: i + 1 })),
});
const file = (id: string): SharedFile => ({ id, name: `${id}.pdf`, size: 10, machine: "host", path: `/tmp/${id}.pdf`, hostName: "h" });

try {
  // ---------- Búsqueda ----------
  assert.equal(fold("  Canción\n\nÑANDÚ "), " cancion nandu ");
  assert.equal(snippetOf("Nada que ver", "cancion"), undefined);
  assert.equal(snippetOf("La Canción\ndel verano", "cancion del"), "La Canción del verano");
  const long = "x ".repeat(100) + "el PRESUPUESTO está listo 🎉 " + "y ".repeat(100);
  const snip = snippetOf(long, "presupuesto esta")!;
  assert.ok(snip.startsWith("…") && snip.endsWith("…") && snip.includes("PRESUPUESTO está") && snip.length < 170, snip);
  assert.ok(!/[\ud800-\udbff]…|…[\udc00-\udfff]/.test(snippetOf("🎉".repeat(80) + "hola" + "🎉".repeat(80), "hola")!));
  const found = searchSessions(
    [session("a", 1, ["Árbol genealógico"]), session("b", 3, ["nada"], "El árbol"), session("c", 2, ["otra cosa"])],
    "ARBOL",
  );
  assert.deepEqual(found.map((r) => r.id), ["b", "a"]);
  assert.equal(found[0].snippet, "");
  assert.equal(found[1].snippet, "Árbol genealógico");
  assert.deepEqual(searchSessions([session("a", 1, ["hola"])], "   "), []);
  assert.equal(searchSessions(Array.from({ length: 80 }, (_, i) => session(`s${i}`, i, ["hola"])), "hola").length, 30);
  console.log("ok: búsqueda sin mayúsculas ni tildes, fragmento, orden y tope");

  // ---------- Lista por páginas ----------
  const many = Array.from({ length: 45 }, (_, i) => session(`p${String(i).padStart(2, "0")}`, 100 + Math.floor(i / 3), ["hola"]));
  const byId = new Map(many.map((s) => [s.id, s]));
  const positions = () => [...byId.values()].map(({ id, updatedAt }) => ({ id, updatedAt }));
  const list = (limit?: number, before?: string) =>
    listSessions(positions(), (id) => byId.get(id), limit === undefined ? undefined : { limit, before: before === undefined ? undefined : parseCursor(before)! });
  const all = list();
  assert.equal(all.next, undefined);
  assert.equal(all.items.length, 45);
  // Con la misma fecha manda el id, para que el corte entre páginas no dependa del azar.
  assert.deepEqual(all.items.slice(0, 4).map((s) => s.id), ["p42", "p43", "p44", "p39"]);
  const first = list(10);
  const second = list(20, first.next);
  const third = list(20, second.next);
  assert.deepEqual([first.items.length, second.items.length, third.items.length, third.next], [10, 20, 15, undefined]);
  assert.deepEqual([...first.items, ...second.items, ...third.items], all.items);
  assert.equal(list(45).next, undefined);
  // Entre páginas sube una ya vista y se borra la del cursor: ni repetidas ni saltos.
  byId.set(first.items[3].id, { ...byId.get(first.items[3].id)!, updatedAt: 999 });
  byId.delete(first.items[9].id);
  assert.deepEqual(list(20, first.next).items, second.items);
  assert.deepEqual(parseCursor("5.5abc"), { updatedAt: 5, id: "5abc" });
  assert.deepEqual(parseCursor("5.25.abc"), { updatedAt: 5.25, id: "abc" });
  for (const wrong of ["", "5", "5.", ".a", "-1.a", "x.a", "5.a/b", "5.a b", "1".repeat(17) + ".a"]) assert.equal(parseCursor(wrong), null, wrong);
  assert.equal(summaryOf(session("v", 1, ["Hola", "Aquí  tienes\nel **informe**"])).preview, "Aquí tienes el **informe**");
  assert.equal(summaryOf(session("v", 1, ["¿Cómo vas?"])).preview, "Tú: ¿Cómo vas?");
  assert.equal(summaryOf(session("v", 1, ["Mira\n\n📎 a.jpg (1,2 MB) · en el portátil: ~/Lemo/a.jpg\n📎 b.txt (3 B)"])).preview, "Tú: Mira 📎 a.jpg (1,2 MB) 📎 b.txt (3 B)");
  assert.ok(!("preview" in summaryOf(session("v", 1))));
  assert.equal(summaryOf(session("v", 1, ["", "🎉".repeat(200)])).preview, "🎉".repeat(140) + "…");
  console.log("ok: lista por páginas (sin repetir ni saltar), cursor y vista previa");

  // ---------- Archivos compartidos ----------
  const ctx = await initHost(home);
  ctx.port = 0;
  let storage = await HostStorage.open(ctx.paths, ctx.key);
  const dir = join(ctx.paths.dataDir, "shared-files");
  const yes = () => true;
  await storage.sessions.put(session("uno", 10, ["Hazme el informe", "Aquí está el informe"]), "uno");
  await storage.sharedFiles.add("uno", file("f1"), 100, yes);
  await storage.sharedFiles.add("uno", file("f2"), 200, yes);
  await storage.sharedFiles.add("uno", file("f1"), 300, yes);
  assert.deepEqual((await storage.sharedFiles.list("uno")).map((e) => [e.file.id, e.at]), [["f2", 200], ["f1", 300]]);
  assert.doesNotMatch(readFileSync(join(dir, "uno.json"), "utf8"), /f1\.pdf/, "debe ir cifrado");
  await storage.sharedFiles.add("nadie", file("f3"), 1, () => false);
  await storage.sharedFiles.add("../fuera", file("f3"), 1, yes);
  assert.ok(!existsSync(join(dir, "nadie.json")) && !existsSync(join(ctx.paths.dataDir, "fuera.json")));
  await Promise.all(Array.from({ length: MAX_SHARED_FILES + 5 }, (_, i) => storage.sharedFiles.add("uno", file(`n${i}`), i, yes)));
  const capped = await storage.sharedFiles.list("uno");
  assert.equal(capped.length, MAX_SHARED_FILES);
  assert.equal(capped.at(-1)!.file.id, `n${MAX_SHARED_FILES + 4}`);
  console.log("ok: apuntados en cola, cifrados, sin repetidos y con tope");

  writeFileSync(join(dir, "uno.json"), "basura");
  assert.deepEqual(await storage.sharedFiles.list("uno"), []);
  await storage.sharedFiles.add("uno", file("f1"), 100, yes);

  writeFileSync(join(dir, "huerfana.json"), "x");
  storage = await HostStorage.open(ctx.paths, ctx.key);
  assert.ok(!existsSync(join(dir, "huerfana.json")) && existsSync(join(dir, "uno.json")));

  // Borrado desde otro equipo (lápida) y descarte por el límite de conversaciones.
  await storage.sessions.put(session("dos", 20), "dos");
  await storage.sharedFiles.add("dos", file("f2"), 1, yes);
  await storage.sessions.remove("dos", 30);
  assert.ok(!existsSync(join(dir, "dos.json")));
  for (let i = 0; i < MAX_SESSIONS; i++) await storage.sessions.put(session(`m${i}`, 1000 + i), `m${i}`);
  assert.equal(storage.sessions.get("uno"), undefined);
  assert.ok(!existsSync(join(dir, "uno.json")));
  console.log("ok: archivo dañado ignorado; se borran con la conversación, por el límite y al arrancar");

  // ---------- El cerebro apunta lo que comparte (las dos vías) ----------
  const brain = new Brain({
    paths: ctx.paths,
    storage,
    hostName: "prueba",
    port: 1,
    certPem: ctx.tls.cert,
    fingerprint256: ctx.fingerprint,
    internalToken: "interno",
    key: ctx.key,
    log: () => undefined,
  });
  await storage.sessions.put(session("charla", 5000, ["Mándame la foto"]), "charla");
  const conv = (brain as any).createConversation("charla");
  const before = Date.now();
  conv.router.deps.hands.deps.shareFile(file("manos"));
  conv.router.deps.browser.deps.shareFile(file("navegador"));
  const noted = await storage.sharedFiles.list("charla");
  assert.deepEqual(noted.map((e) => e.file.id), ["manos", "navegador"]);
  assert.ok(noted.every((e) => e.at >= before));
  brain.dispose();
  console.log("ok: file_shared de las manos y del navegador queda apuntado");

  // ---------- Rutas ----------
  const logs: string[] = [];
  const realLog = console.log;
  console.log = (...args: unknown[]) => void logs.push(args.join(" "));
  const server = await startServer({
    ctx,
    storage,
    devices: new DeviceStore(ctx.paths),
    screen: {} as never,
    browser: {} as never,
    brain: { sessions: brain.sessions.bind(brain), searchable: brain.searchable.bind(brain) } as never,
    internalToken: "interno",
  });
  const port = (server.address() as AddressInfo).port;
  const call = (method: string, path: string, body?: unknown, token = "interno"): Promise<{ status: number; json: any }> =>
    new Promise((resolve, reject) => {
      const req = request(
        { host: "127.0.0.1", port, path, method, ca: ctx.tls.cert, rejectUnauthorized: false, headers: { Authorization: `Bearer ${token}` } },
        (res) => {
          let text = "";
          res.on("data", (c) => (text += c));
          res.on("end", () => resolve({ status: res.statusCode!, json: JSON.parse(text) }));
        },
      );
      req.on("error", reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  try {
    const files = await call("GET", "/v1/agent/sessions/charla/files");
    assert.equal(files.status, 200);
    assert.deepEqual(files.json.items.map((e: any) => e.file.id), ["manos", "navegador"]);
    assert.equal((await call("GET", "/v1/agent/sessions/m199/files")).json.items.length, 0);
    assert.equal((await call("GET", "/v1/agent/sessions/no-existe/files")).status, 404);
    assert.equal((await call("GET", "/v1/agent/sessions/charla/files", undefined, "malo")).status, 401);
    const hits = await call("POST", "/v1/agent/search", { query: "MANDAME la" });
    assert.equal(hits.status, 200);
    assert.deepEqual(hits.json.items, [{ id: "charla", title: "Charla", updatedAt: 5000, snippet: "Mándame la foto" }]);
    assert.equal((await call("POST", "/v1/agent/search", { query: "x".repeat(201) })).status, 400);
    assert.equal((await call("POST", "/v1/agent/search", {})).status, 400);
    assert.equal((await call("POST", "/v1/agent/search", { query: "foto" }, "malo")).status, 401);
    assert.equal((await call("GET", "/v1/agent/search")).status, 405);
    const whole = await call("GET", "/v1/agent/sessions");
    assert.equal(whole.json.next, undefined);
    assert.equal(whole.json.items[0].id, "charla");
    const page = await call("GET", "/v1/agent/sessions?limit=10");
    assert.deepEqual(page.json.items, whole.json.items.slice(0, 10));
    const more = await call("GET", `/v1/agent/sessions?limit=20&before=${page.json.next}`);
    assert.deepEqual(more.json.items, whole.json.items.slice(10, 30));
    for (const wrong of ["limit=0", "limit=101", "limit=diez", "limit=", "limit=5&before=", "limit=5&before=hola"]) {
      assert.equal((await call("GET", `/v1/agent/sessions?${wrong}`)).status, 400, wrong);
    }
    assert.equal((await call("GET", "/v1/agent/sessions?limit=10", undefined, "malo")).status, 401);
  } finally {
    server.close();
    console.log = realLog;
  }
  assert.ok(logs.some((l) => l.includes("/v1/agent/search")));
  assert.doesNotMatch(logs.join("\n"), /MANDAME|Mándame/i, "la consulta no se registra");
  console.log("ok: rutas de la lista, los archivos y la búsqueda (autenticadas, con límites y sin registrar la consulta)");
} finally {
  rmSync(home, { recursive: true, force: true });
}
