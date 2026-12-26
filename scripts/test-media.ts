// Pruebas de las imágenes y archivos en el chat: la herramienta show_image (en los motores), la
// carpeta de imágenes, la miniatura del host (ffmpeg real) y lo que se recuerda por conversación.
// Las ejecuta scripts/test-media.mjs (npm no lo usa).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { request } from "node:https";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { Assistant } from "../src/main/agent/assistant";
import { runShowImage, seenImages, SHOW_IMAGE_PER_TURN, type SeenImage } from "../src/main/agent/show-image";
import { Work } from "../src/main/agent/work";
import { conversationFiles, hostEntry, readPreview } from "../src/main/chat-media";
import { ImageOutbox } from "../src/main/media/outbox";
import { describeMedia, imageSize, sniffMedia } from "../src/main/media/sniff";
import { AssistantRouter } from "../src/main/providers/router";
import type { EngineDeps } from "../src/main/providers/types";
import { SessionStore } from "../src/main/sessions/store";
import { Brain } from "../src/host/brain/brain";
import { agentImagesDir } from "../src/host/inbox";
import { DeviceStore } from "../src/host/pairing";
import { startServer } from "../src/host/server";
import { initHost, setToolsEnabled } from "../src/host/setup";
import { HostStorage } from "../src/host/storage";
import { Thumbnailer } from "../src/host/thumbs";
import { DEFAULT_SETTINGS, type AssistantEvent, type Session, type SharedFile, type Settings } from "../src/shared/types";

assert.ok(process.env.LEMO_HOST_HOME && homedir().includes("lemo-test-media-"), "ejecútalo con scripts/test-media.mjs");
const root = join(process.env.LEMO_USER_DATA!, "..", "archivos");
mkdirSync(root, { recursive: true });
const at = (name: string) => join(root, name);
const ffmpeg = (args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);

// ---------- Archivos de prueba (reales, con ffmpeg) ----------
ffmpeg(["-f", "lavfi", "-i", "testsrc=size=800x600", "-frames:v", "1", at("grande.png")]);
ffmpeg(["-f", "lavfi", "-i", "testsrc=size=64x48", "-frames:v", "1", at("chica.png")]);
ffmpeg(["-f", "lavfi", "-i", "testsrc=size=320x200", "-frames:v", "1", at("foto.jpg")]);
ffmpeg(["-f", "lavfi", "-i", "testsrc=size=120x90", "-frames:v", "1", at("anim.gif")]);
ffmpeg(["-f", "lavfi", "-i", "testsrc=size=200x100", "-frames:v", "1", at("web.webp")]);
ffmpeg(["-f", "lavfi", "-i", "testsrc=size=640x360:rate=10", "-t", "3", "-pix_fmt", "yuv420p", at("clip.mp4")]);
ffmpeg(["-f", "lavfi", "-i", "testsrc=size=64x64:rate=10", "-t", "0.4", "-pix_fmt", "yuv420p", at("corto.webm")]);
writeFileSync(at("mentira.png"), "esto no es una imagen, solo lo dice su nombre");
writeFileSync(at("dibujo.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
writeFileSync(at("lista.mp4"), `#EXTM3U\n#EXTINF:3,\nfile:${at("clip.mp4")}\n#EXTINF:3,\nhttp://127.0.0.1:1/x.ts\n`);
const b64 = (name: string) => readFileSync(at(name)).toString("base64");

for (const [name, mime, width, height] of [
  ["grande.png", "image/png", 800, 600], ["foto.jpg", "image/jpeg", 320, 200], ["anim.gif", "image/gif", 120, 90], ["web.webp", "image/webp", 200, 100],
] as const) {
  assert.deepEqual(describeMedia(at(name)), { mime, width, height }, name);
}
assert.equal(describeMedia(at("clip.mp4")).mime, "video/mp4");
assert.equal(describeMedia(at("corto.webm")).mime, "video/webm");
for (const name of ["mentira.png", "dibujo.svg", "lista.mp4"]) assert.deepEqual(describeMedia(at(name)), {}, name);
assert.equal(sniffMedia(Buffer.from("\0\0\0\x18ftypheic\0\0\0\0", "latin1")), undefined, "HEIC no es un vídeo");
assert.deepEqual(describeMedia(at("no-existe")), {});
console.log("ok: tipo y medidas por el contenido; nombres que mienten, SVG y listas fuera");

// ---------- show_image ----------
const A: SeenImage = { data: b64("chica.png"), mediaType: "image/png" };
const B: SeenImage = { data: b64("foto.jpg"), mediaType: "image/jpeg" };
const claude = [
  { role: "user", content: "hola" },
  { role: "assistant", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }] },
  { role: "user", content: [{ type: "tool_result", tool_use_id: "1", content: [{ type: "image", source: { type: "base64", media_type: A.mediaType, data: A.data } }] }] },
  { role: "user", content: [{ type: "image", source: { type: "base64", media_type: B.mediaType, data: B.data } }] },
];
const chat = [
  { role: "tool", tool_call_id: "1", content: "ok" },
  { role: "user", content: [{ type: "image_url", image_url: { url: `data:image/png;base64,${A.data}` } }, { type: "image_url", image_url: { url: "https://example.com/x.png" } }] },
  { role: "user", content: [{ type: "image_url", image_url: { url: `data:image/png;base64,${A.data}` } }] },
  { role: "user", content: [{ type: "image_url", image_url: { url: `data:image/jpeg;base64,${B.data}` } }] },
];
const responses = [
  { type: "function_call_output", call_id: "1", output: "ok" },
  { role: "user", content: [{ type: "input_image", image_url: `data:image/png;base64,${A.data}` }] },
  { role: "user", content: [{ type: "input_image", image_url: `data:image/jpeg;base64,${B.data}` }] },
];
for (const history of [claude, chat, responses]) assert.deepEqual(seenImages(history).map((i) => i.data), [A.data, B.data]);

const shown: Array<{ image: SeenImage; caption?: string }> = [];
const show = async (image: SeenImage, caption?: string) => void shown.push({ image, caption });
const turn = new AbortController();
let res = await runShowImage({}, [{ role: "user", content: "hola" }], show, turn.signal);
assert.ok(res.isError && /No hay ninguna imagen/.test(res.text), res.text);
res = await runShowImage({ caption: "Antes" }, claude, show, turn.signal);
assert.equal(res.isError, false);
assert.equal(shown.at(-1)!.image.data, B.data);
await runShowImage({ back: 1 }, claude, show, turn.signal);
assert.equal(shown.at(-1)!.image.data, A.data);
for (const back of [2, -1, 1.5, "1", 9]) assert.ok((await runShowImage({ back }, claude, show, turn.signal)).isError, String(back));
while (shown.length < SHOW_IMAGE_PER_TURN) assert.equal((await runShowImage({}, claude, show, turn.signal)).isError, false);
res = await runShowImage({}, claude, show, turn.signal);
assert.ok(res.isError && shown.length === SHOW_IMAGE_PER_TURN, "tope por petición");
assert.equal((await runShowImage({}, claude, show, new AbortController().signal)).isError, false, "otra petición empieza de cero");
const stopped = new AbortController();
stopped.abort();
assert.ok((await runShowImage({}, claude, show, stopped.signal)).isError);
res = await runShowImage({}, claude, async () => { throw new Error("sin sitio"); }, new AbortController().signal);
assert.ok(res.isError && /sin sitio/.test(res.text));
console.log("ok: show_image en los tres formatos, sin imagen, N anterior, topes y errores");

// ---------- Motor de Chat Completions contra un proveedor falso ----------
type Body = { tools?: Array<{ function: { name: string } }>; messages: unknown[] };
async function chatRun(vision: boolean, calls: Array<{ name: string; args: unknown }>) {
  const bodies: Body[] = [];
  const replies = [...calls];
  const server = createServer((req, response) => {
    if (!req.url?.endsWith("/chat/completions")) {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      bodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Body);
      const reply = replies.shift();
      response.writeHead(200, { "content-type": "text/event-stream" });
      const send = (delta: unknown, finish: string | null) =>
        response.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: "fake", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      if (reply) {
        send({ tool_calls: [{ index: 0, id: `c${bodies.length}`, type: "function", function: { name: reply.name, arguments: JSON.stringify(reply.args) } }] }, null);
        send({}, "tool_calls");
      } else {
        send({ role: "assistant", content: "Listo." }, null);
        send({}, "stop");
      }
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const settings: Settings = structuredClone(DEFAULT_SETTINGS);
  settings.provider = "custom";
  settings.providers.custom = { ...settings.providers.custom, model: "fake", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, vision };
  settings.memory = false;
  settings.webSearch = false;
  settings.requireApproval = false;
  const events: AssistantEvent[] = [];
  const sent: SeenImage[] = [];
  const router = new AssistantRouter({
    getSettings: () => settings,
    emit: (e: AssistantEvent) => events.push(e),
    requestApproval: async () => true,
    getCredentials: async () => ({}),
    getSearchKey: () => undefined,
    memory: { list: () => [] },
    hands: { isEnabled: () => false, promptSection: async () => "" },
    computer: {
      reset: async () => {},
      promptSection: () => "",
      isLocal: () => false,
      targetLabel: () => "prueba",
      describe: () => "Mirando la pantalla",
      execute: async () => [{ type: "image", source: { type: "base64", media_type: "image/png", data: A.data } }],
    },
    showImage: async (image: SeenImage) => void sent.push(image),
  } as unknown as EngineDeps);
  try {
    await router.send("Enséñame la pantalla.");
  } finally {
    server.close();
  }
  return { bodies, sent, events };
}
{
  const run = await chatRun(true, [{ name: "show_image", args: {} }, { name: "computer", args: { action: "screenshot" } }, { name: "show_image", args: { caption: "La pantalla" } }]);
  assert.ok(run.bodies[0].tools!.some((t) => t.function.name === "show_image"), JSON.stringify(run.events));
  assert.match(JSON.stringify(run.bodies[1].messages), /No hay ninguna imagen/);
  assert.deepEqual(run.sent, [{ data: A.data, mediaType: "image/png" }], "solo lo que ya le había llegado, tal cual");
  assert.match(JSON.stringify(run.bodies.at(-1)!.messages), /Imagen enviada al chat/);
  const blind = await chatRun(false, []);
  assert.ok(!(blind.bodies[0].tools ?? []).some((t) => t.function.name === "show_image"), "sin visión no se ofrece");
}
console.log("ok: motor Chat Completions ofrece show_image solo con visión y manda lo que vio el modelo");

// ---------- Motor de Claude (reparto de herramientas) ----------
{
  const sent: SeenImage[] = [];
  const deps = {
    getSettings: () => ({ ...structuredClone(DEFAULT_SETTINGS), requireApproval: true }),
    emit: () => {},
    requestApproval: async () => assert.fail("no pide permiso"),
    memory: { list: () => [] },
    computer: { describe: () => "", isLocal: () => false, execute: async () => assert.fail("no toma capturas") },
    showImage: async (image: SeenImage) => void sent.push(image),
  } as unknown as EngineDeps;
  const engine = new Assistant(deps) as unknown as {
    runToolUses(uses: unknown[], settings: Settings, signal: AbortSignal, work: Work, history: unknown[]): Promise<Array<{ content: unknown; is_error?: boolean; toolset_name?: string }>>;
  };
  const results = await engine.runToolUses(
    [{ type: "tool_use", id: "t1", name: "show_image", input: { caption: "x" } }],
    deps.getSettings(), new AbortController().signal, Work.forTurn(deps), claude,
  );
  assert.equal(results[0].is_error, false, String(results[0].content));
  assert.equal(results[0].toolset_name, undefined, "no es una acción de computer use");
  assert.equal(sent[0].data, B.data);
}
console.log("ok: motor de Claude, sin permiso ni captura");

// ---------- Carpeta de imágenes ----------
{
  const dir = at("salida");
  const box = new ImageOutbox(dir, { files: 3, bytes: 10_000_000 });
  const save = (session: string, now: number, caption?: string) => box.save(session, A, { caption, machine: "pc", now });
  const first = await save("s1", 1_000, "  " + "p".repeat(500));
  assert.equal(first.mime, "image/png");
  assert.deepEqual([first.width, first.height, first.size], [64, 48, statSync(at("chica.png")).size]);
  assert.equal(first.caption!.length, 300);
  assert.match(first.name, /^imagen-\d{8}-\d{6}\.png$/);
  assert.deepEqual(readFileSync(first.path), readFileSync(at("chica.png")), "tal como llegó");
  writeFileSync(join(dir, "mio.png"), "del usuario");
  await save("s1", 2_000);
  const third = await save("s2", 3_000);
  const fourth = await save("s2", 4_000);
  assert.ok(!existsSync(first.path) && existsSync(third.path) && existsSync(join(dir, "mio.png")), "al pasar el tope sale la más vieja, solo de Lemo");
  assert.equal(await box.owned(join(dir, "mio.png")), undefined);
  assert.equal(await box.owned(at("chica.png")), undefined);
  assert.ok(await box.owned(fourth.path));
  await box.removeSession("s2");
  assert.ok(!existsSync(third.path) && !existsSync(fourth.path));
  assert.equal(readdirSync(dir).length, 2);
  await box.prune([]);
  assert.deepEqual(readdirSync(dir), ["mio.png"]);
  const small = new ImageOutbox(at("salida-bytes"), { files: 100, bytes: 1 });
  const kept = await small.save("s", A, { machine: "pc", now: 1 });
  const newer = await small.save("s", A, { machine: "pc", now: 2 });
  assert.ok(!existsSync(kept.path) && existsSync(newer.path), "tope de bytes; la recién guardada se queda");
  await assert.rejects(box.save("s", { data: b64("mentira.png") }, { machine: "pc" }));
  await assert.rejects(box.save("s", { data: b64("clip.mp4") }, { machine: "pc" }));
}
console.log("ok: carpeta de imágenes con topes; solo borra lo que creó Lemo y por conversación");

// ---------- Host: cerebro, borrado y rutas ----------
const ctx = await initHost(process.env.LEMO_HOST_HOME!);
ctx.port = 0;
const storage = await HostStorage.open(ctx.paths, ctx.key);
assert.equal(storage.images.dir, agentImagesDir());
const session = (id: string): Session => ({ id, title: "Charla", createdAt: 1, updatedAt: 5, messageCount: 0, provider: "custom", model: "fake", messages: [] });
await storage.sessions.put(session("charla"), "charla");
const brain = new Brain({
  paths: ctx.paths, storage, hostName: "prueba", port: 1, certPem: ctx.tls.cert,
  fingerprint256: ctx.fingerprint, internalToken: "interno", key: ctx.key, log: () => undefined,
});
const conv = (brain as any).createConversation("charla");
await conv.router.deps.showImage(B, "El resultado");
const mine: SharedFile = { id: "usuario", name: "grande.png", size: 1, machine: "host", path: at("grande.png"), hostName: "prueba" };
conv.router.deps.hands.deps.shareFile(mine);
conv.router.deps.browser.deps.shareFile({ ...mine, id: "nav", name: "clip.mp4", path: at("clip.mp4") });
const noted = await storage.sharedFiles.list("charla");
assert.equal(noted.length, 3);
const [imageEntry, userEntry, videoEntry] = noted.map((e) => e.file);
assert.deepEqual(
  [imageEntry.mime, imageEntry.width, imageEntry.height, imageEntry.caption, imageEntry.machine],
  ["image/jpeg", 320, 200, "El resultado", "host"],
);
assert.ok(imageEntry.path.startsWith(agentImagesDir()));
assert.deepEqual([userEntry.mime, userEntry.width, userEntry.height], ["image/png", 800, 600]);
assert.equal(videoEntry.mime, "video/mp4");
brain.dispose();
console.log("ok: el cerebro guarda la imagen, la apunta con sus datos y describe lo que comparte");

const logs: string[] = [];
const realLog = console.log;
console.log = (...args: unknown[]) => void logs.push(args.join(" "));
const server = await startServer({
  ctx, storage, devices: new DeviceStore(ctx.paths), screen: {} as never, browser: {} as never, brain: {} as never, internalToken: "interno",
});
const port = (server.address() as AddressInfo).port;
const get = (path: string, token = "interno") =>
  new Promise<{ status: number; body: Buffer; type: string; duration?: string; error?: string }>((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path, ca: ctx.tls.cert, rejectUnauthorized: false, headers: { Authorization: `Bearer ${token}` } },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (c: Buffer) => chunks.push(c));
        response.on("end", () => {
          const body = Buffer.concat(chunks);
          const type = String(response.headers["content-type"]);
          resolve({
            status: response.statusCode!, body, type,
            duration: response.headers["x-lemo-duration"] as string | undefined,
            error: type.includes("json") ? JSON.parse(body.toString()).error : undefined,
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
const thumb = (file: string, w = 320, token?: string) => get(`/v1/tools/thumb?w=${w}&path=${encodeURIComponent(file)}`, token);
try {
  assert.equal((await thumb(imageEntry.path, 320, "malo")).status, 401);
  assert.equal((await get("/v1/tools/thumb")).status, 400);
  // Herramientas apagadas: solo lo que Lemo guardó (imágenes y descargas).
  assert.equal((await thumb(imageEntry.path)).status, 200);
  assert.equal((await get(`/v1/tools/download?path=${encodeURIComponent(imageEntry.path)}`)).body.length, imageEntry.size);
  for (const route of ["thumb", "download"]) {
    assert.equal((await get(`/v1/tools/${route}?path=${encodeURIComponent(at("grande.png"))}`)).error, "tools_disabled", route);
    assert.equal((await get(`/v1/tools/${route}?path=${encodeURIComponent(join(agentImagesDir(), "..", "..", "archivos", "grande.png"))}`)).error, "tools_disabled", route);
  }
  writeFileSync(join(agentImagesDir(), "ajeno.png"), readFileSync(at("chica.png")));
  assert.equal((await thumb(join(agentImagesDir(), "ajeno.png"))).error, "tools_disabled", "en la carpeta pero no lo creó Lemo");
  await setToolsEnabled(ctx.paths, true);

  const small = await thumb(at("grande.png"), 150);
  assert.equal(small.type, "image/jpeg");
  assert.deepEqual(imageSize(small.body), { width: 160, height: 120 });
  assert.deepEqual(imageSize((await thumb(at("grande.png"), 100_000)).body), { width: 800, height: 600 }, "no amplía ni pasa del ancho máximo");
  for (const name of ["foto.jpg", "anim.gif", "web.webp"]) {
    const out = await thumb(at(name), 160);
    assert.equal(out.status, 200, name);
    assert.ok(imageSize(out.body)!.width <= 160, name);
  }
  const video = await thumb(at("clip.mp4"), 320);
  assert.equal(video.status, 200);
  assert.deepEqual(imageSize(video.body), { width: 320, height: 180 });
  assert.equal(video.duration, "3");
  assert.equal((await thumb(at("corto.webm"))).status, 200, "más corto que un segundo");
  for (const name of ["mentira.png", "dibujo.svg", "lista.mp4"]) {
    const out = await thumb(at(name));
    assert.deepEqual([out.status, out.error], [415, "thumb_unsupported"], name);
  }
  assert.equal((await thumb(at("no-existe.png"))).status, 404);
  assert.notEqual((await thumb(root)).status, 200);
  // Un vídeo cortado: error claro, sin tumbar el servidor.
  writeFileSync(at("roto.mp4"), readFileSync(at("clip.mp4")).subarray(0, 200));
  assert.equal((await thumb(at("roto.mp4"))).error, "thumb_unavailable");
  const downloaded = await get(`/v1/tools/download?path=${encodeURIComponent(at("clip.mp4"))}`);
  assert.equal(downloaded.body.length, statSync(at("clip.mp4")).size);
} finally {
  server.close();
  console.log = realLog;
}
console.log("ok: /v1/tools/thumb con ffmpeg: autenticación, permisos, rutas, tipos falsos y vídeo con duración");

// ---------- Sin ffmpeg y rutas raras ----------
{
  const none = new Thumbnailer("ffmpeg-que-no-existe");
  const small = await none.thumb(at("grande.png"), 160);
  assert.equal(small.mime, "image/png");
  assert.deepEqual(small.bytes, readFileSync(at("grande.png")));
  writeFileSync(at("enorme.png"), Buffer.concat([readFileSync(at("grande.png")), Buffer.alloc(2 * 1024 * 1024)]));
  await assert.rejects(none.thumb(at("enorme.png"), 160), (e: any) => e.code === "thumb_unavailable");
  await assert.rejects(none.thumb(at("clip.mp4"), 160), (e: any) => e.code === "thumb_unavailable");
  // Una ruta que empieza por «-» sigue siendo una ruta.
  const cwd = process.cwd();
  process.chdir(root);
  try {
    copyFileSync("clip.mp4", "-y.mp4");
    assert.equal((await new Thumbnailer().thumb("-y.mp4", 160)).mime, "image/jpeg");
  } finally {
    process.chdir(cwd);
  }
}
console.log("ok: sin ffmpeg (simulado con un nombre que no existe) y ruta que empieza por «-»");

// ---------- Borrado con la conversación y compatibilidad ----------
assert.ok(existsSync(imageEntry.path));
await storage.sessions.remove("charla", 10);
assert.ok(!existsSync(imageEntry.path), "su imagen se borra");
assert.ok(existsSync(at("grande.png")) && existsSync(at("clip.mp4")), "lo compartido del usuario no");
const orphan = await storage.images.save("ya-no-esta", A, { machine: "host" });
await HostStorage.open(ctx.paths, ctx.key);
assert.ok(!existsSync(orphan.path), "al arrancar se limpia lo huérfano");

await storage.sessions.put(session("vieja"), "vieja");
await storage.sharedFiles.add("vieja", { id: "a", name: "x.pdf", size: 1, machine: "host", path: "/x.pdf" }, 1, () => true);
await storage.sharedFiles.add("vieja", { id: "b", name: "y.png", size: 1, machine: "host", path: "/y.png", width: -3, height: 2, caption: 7, extra: "no" } as any, 2, () => true);
const [plain, dirty] = (await storage.sharedFiles.list("vieja")).map((e) => e.file);
assert.deepEqual(Object.keys(plain), ["id", "name", "size", "machine", "path"]);
assert.deepEqual(Object.keys(dirty), ["id", "name", "size", "machine", "path"]);
console.log("ok: borrado con la conversación, limpieza al arrancar y archivos sin los campos nuevos");

// ---------- Escritorio: memoria por conversación y vista previa ----------
{
  const store = new SessionStore();
  await store.load();
  const images = new ImageOutbox(join(process.env.LEMO_USER_DATA!, "imagenes-chat"));
  const removed: string[] = [];
  store.onRemoved((id) => {
    removed.push(id);
    void images.removeSession(id);
  });
  const id = "abc-123456";
  await store.addSharedFile(id, mine, 1);
  assert.deepEqual(await store.sharedFiles(id), [], "sin conversación guardada no se apunta");
  await store.save({ ...session(id), messageCount: 1, messages: [{ role: "user", text: "hola", at: 1 }] });
  const file = await images.save(id, A, { caption: "Secreto", machine: "pc" });
  await store.addSharedFile(id, file, 5);
  await store.addSharedFile(id, mine, 3);
  assert.deepEqual((await store.sharedFiles(id)).map((e) => [e.file.id, e.at]), [["usuario", 3], [file.id, 5]]);
  const raw = readdirSync(join(process.env.LEMO_USER_DATA!, "sessions"))
    .map((n) => readFileSync(join(process.env.LEMO_USER_DATA!, "sessions", n)).toString("latin1")).join("");
  assert.ok(!raw.includes("Secreto") && !raw.includes("grande.png"), "cifrado");
  assert.deepEqual(store.ids(), [id]);
  await store.remove(id);
  await images.prune(store.ids()); // espera a la cola de la carpeta
  assert.deepEqual(removed, [id]);
  assert.ok(!existsSync(file.path) && existsSync(mine.path));
  assert.deepEqual(await store.sharedFiles(id), []);

  const deps = { getClient: () => null, tempDir: at("temp") };
  const local = (name: string): SharedFile => ({ id: name, name, size: 1, machine: "pc", path: at(name) });
  assert.equal((await readPreview(local("foto.jpg"), deps))!.mime, "image/jpeg");
  assert.equal((await readPreview(local("clip.mp4"), deps))!.kind, "video");
  assert.equal(await readPreview(local("mentira.png"), deps), null);
  assert.equal(await readPreview(local("no-existe.png"), deps), null);
  assert.equal(await readPreview({ ...local("foto.jpg"), machine: "host" }, deps), null, "sin host no hay vista previa");
  // Lo del host nunca puede hacer que este PC lea una ruta suya.
  const forged = hostEntry({ at: 1, file: { ...local("foto.jpg"), name: "..\\..\\evil.png" } });
  assert.deepEqual([forged!.file.machine, forged!.file.name], ["host", "evil.png"]);
  assert.equal(hostEntry({ at: 1 } as any), undefined);
  const client = { agentSessionFiles: async () => ({ items: [{ at: 2, file: local("foto.jpg") }, { at: 9, file: mine }] }) } as any;
  const merged = await conversationFiles("s", [{ at: 4, file: mine }], client);
  assert.deepEqual(merged.map((e) => [e.file.id, e.at, e.file.machine]), [["foto.jpg", 2, "host"], ["usuario", 4, "host"]]);
  const old = { agentSessionFiles: async () => { throw new Error("404"); } } as any;
  assert.equal((await conversationFiles("s", [{ at: 4, file: mine }], old)).length, 1, "un host anterior no rompe nada");
}
console.log("ok: escritorio: archivos cifrados por conversación, borrado, vista previa por contenido y host");
rmSync(root, { recursive: true, force: true });
process.exit(0);
