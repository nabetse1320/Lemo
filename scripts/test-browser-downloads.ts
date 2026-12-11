// Pruebas de las descargas del navegador del host (nombres, cookies, detección en la carpeta y la
// descarga directa contra un servidor local). No forman parte del paquete: las ejecuta
// scripts/test-browser-downloads.mjs.
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  collectNewDownloads,
  cookieHeaderFor,
  cookiesFromBidi,
  DownloadError,
  downloadToFolder,
  extensionOf,
  filenameFromContentDisposition,
  filenameFromUrl,
  isTransientName,
  sanitizeFileName,
  snapshotFolder,
  uniqueFileName,
  DOWNLOAD_NAME_MAX,
  type BrowserCookie,
} from "../src/host/browser-downloads";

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

// ---------- Nombres ----------

await test("sanear: quita rutas, caracteres prohibidos y puntos iniciales", () => {
  assert.equal(sanitizeFileName("../../etc/passwd"), "_.._etc_passwd");
  assert.equal(sanitizeFileName("..\\..\\x.pdf"), "_.._x.pdf");
  assert.equal(sanitizeFileName(".bashrc"), "bashrc");
  assert.equal(sanitizeFileName("a:b*c?.txt"), "a_b_c_.txt");
  assert.equal(sanitizeFileName("   "), "descarga");
  assert.equal(sanitizeFileName("..."), "descarga");
  assert.equal(sanitizeFileName("informe.pdf."), "informe.pdf");
  assert.equal(sanitizeFileName("con\u0000control\n.zip"), "concontrol.zip");
});

await test("sanear: máximo de longitud conservando la extensión", () => {
  const long = "a".repeat(300) + ".pdf";
  const out = sanitizeFileName(long);
  assert.equal(Array.from(out).length, DOWNLOAD_NAME_MAX);
  assert.ok(out.endsWith(".pdf"));
});

await test("Content-Disposition: filename simple, con comillas y RFC 5987", () => {
  assert.equal(filenameFromContentDisposition('attachment; filename="factura 1.pdf"'), "factura 1.pdf");
  assert.equal(filenameFromContentDisposition("attachment; filename=doc.txt"), "doc.txt");
  assert.equal(
    filenameFromContentDisposition("attachment; filename*=UTF-8''inf%C3%B3rme%20final.pdf"),
    "infórme final.pdf",
  );
  // RFC 5987 tiene prioridad sobre filename.
  assert.equal(
    filenameFromContentDisposition("attachment; filename=\"x.pdf\"; filename*=UTF-8''y%20z.pdf"),
    "y z.pdf",
  );
  assert.equal(filenameFromContentDisposition("inline"), undefined);
  assert.equal(filenameFromContentDisposition(null), undefined);
  assert.equal(filenameFromContentDisposition('attachment; filename=""'), undefined);
});

await test("Content-Disposition: filename no confunde otros parámetros", () => {
  assert.equal(filenameFromContentDisposition('attachment; xfilename="no.pdf"'), undefined);
});

await test("nombre desde la ruta de la dirección", () => {
  assert.equal(filenameFromUrl("https://ejemplo.com/a/b%20c.pdf?x=1"), "b c.pdf");
  assert.equal(filenameFromUrl("https://ejemplo.com/"), undefined);
  assert.equal(filenameFromUrl("no es una url"), undefined);
});

await test("nombre libre: añade (2), (3) antes de la extensión", () => {
  const taken = new Set(["informe.pdf", "informe (2).pdf"]);
  assert.equal(uniqueFileName("otro.pdf", (n) => taken.has(n)), "otro.pdf");
  assert.equal(uniqueFileName("informe.pdf", (n) => taken.has(n)), "informe (3).pdf");
  assert.equal(uniqueFileName("sin", (n) => n === "sin"), "sin (2)");
});

await test("extensión y temporales", () => {
  assert.equal(extensionOf("informe.pdf"), ".pdf");
  assert.equal(extensionOf("archivo"), "");
  assert.equal(extensionOf(".oculto"), "");
  assert.equal(isTransientName("x.pdf.part"), true);
  assert.equal(isTransientName(".lemo-ab.part"), true);
  assert.equal(isTransientName("x.crdownload"), true);
  assert.equal(isTransientName("x.pdf"), false);
});

// ---------- Cookies ----------

await test("cookies de BiDi: solo texto, con caducidad en ms", () => {
  const parsed = cookiesFromBidi({
    cookies: [
      { name: "sid", value: { type: "string", value: "abc" }, domain: ".ejemplo.com", path: "/", secure: true, expiry: 2_000_000_000 },
      { name: "bin", value: { type: "base64", value: "AAAA" }, domain: "ejemplo.com", path: "/", secure: false },
      { name: "", value: { type: "string", value: "x" }, domain: "a", path: "/", secure: false },
    ],
  });
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]?.name, "sid");
  assert.equal(parsed[0]?.expiresMs, 2_000_000_000_000);
  assert.deepEqual(cookiesFromBidi(undefined), []);
  assert.deepEqual(cookiesFromBidi({ cookies: "no" }), []);
});

await test("cabecera Cookie: dominio, subdominios, ruta, seguras y caducadas", () => {
  const cookies: BrowserCookie[] = [
    { name: "a", value: "1", domain: "ejemplo.com", path: "/", secure: false },
    { name: "b", value: "2", domain: ".ejemplo.com", path: "/", secure: false },
    { name: "c", value: "3", domain: "ejemplo.com", path: "/zona", secure: false },
    { name: "d", value: "4", domain: "ejemplo.com", path: "/", secure: true },
    { name: "e", value: "5", domain: "ejemplo.com", path: "/", secure: false, expiresMs: 1000 },
    { name: "f", value: "6", domain: "otro.com", path: "/", secure: false },
    { name: "g", value: "7", domain: "evilejemplo.com", path: "/", secure: false },
  ];
  const now = 5000;
  assert.equal(cookieHeaderFor(cookies, new URL("https://ejemplo.com/x"), now), "a=1; b=2; d=4");
  assert.equal(cookieHeaderFor(cookies, new URL("http://ejemplo.com/x"), now), "a=1; b=2");
  assert.equal(cookieHeaderFor(cookies, new URL("https://www.ejemplo.com/zona/x"), now), "b=2");
  assert.equal(cookieHeaderFor(cookies, new URL("https://ejemplo.com/zona/x"), now), "a=1; b=2; c=3; d=4");
  assert.equal(cookieHeaderFor(cookies, new URL("https://ejemplo.com/zonaX"), now), "a=1; b=2; d=4");
  assert.equal(cookieHeaderFor([], new URL("https://ejemplo.com/"), now), "");
});

// ---------- Carpeta y detección ----------

const dir = mkdtempSync(join(tmpdir(), "lemo-test-downloads-"));
try {
  await test("detección: archivos nuevos completos; ignora temporales y los que ya estaban", async () => {
    writeFileSync(join(dir, "antiguo.pdf"), "viejo");
    const before = snapshotFolder(dir);
    setTimeout(() => {
      writeFileSync(join(dir, "nuevo.pdf"), "contenido");
      writeFileSync(join(dir, "nuevo2.zip.part"), "a medias");
    }, 100);
    const found = await collectNewDownloads(dir, before);
    assert.deepEqual(found.map((f) => f.name), ["nuevo.pdf"]);
    assert.equal(found[0]?.size, "contenido".length);
    assert.equal(found[0]?.path, join(dir, "nuevo.pdf"));
  });

  await test("descarga directa: redirección, nombre, cookies, Referer y agente de usuario", async () => {
    const seen: Array<{ url: string; cookie?: string; referer?: string; ua?: string }> = [];
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      seen.push({
        url: req.url ?? "",
        cookie: req.headers.cookie,
        referer: req.headers.referer,
        ua: req.headers["user-agent"],
      });
      if (req.url === "/entrar") {
        res.writeHead(302, { Location: "/archivo" });
        res.end();
        return;
      }
      if (req.url === "/falla") {
        res.writeHead(404);
        res.end("no");
        return;
      }
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": "attachment; filename*=UTF-8''inf%C3%B3rme.pdf",
      });
      res.end("datos del archivo");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as { port: number }).port;
    try {
      const cookies: BrowserCookie[] = [{ name: "s", value: "abc", domain: "127.0.0.1", path: "/", secure: false }];
      const out = await downloadToFolder({
        url: new URL(`http://127.0.0.1:${port}/entrar`),
        referer: "http://127.0.0.1:9/pagina",
        userAgent: "AgenteDePrueba/1.0",
        cookies,
        dir,
      });
      assert.equal(out.name, "infórme.pdf");
      assert.equal(out.size, "datos del archivo".length);
      assert.equal(out.path, join(dir, "infórme.pdf"));
      assert.equal(seen.length, 2);
      assert.equal(seen[0]?.cookie, "s=abc");
      assert.equal(seen[0]?.referer, "http://127.0.0.1:9/pagina");
      assert.equal(seen[0]?.ua, "AgenteDePrueba/1.0");

      // Segunda descarga del mismo nombre: no pisa el archivo existente.
      const again = await downloadToFolder({
        url: new URL(`http://127.0.0.1:${port}/archivo`),
        userAgent: "AgenteDePrueba/1.0",
        cookies: [],
        dir,
      });
      assert.equal(again.name, "infórme (2).pdf");

      // Error del servidor: mensaje en español y ningún temporal en la carpeta.
      await assert.rejects(
        downloadToFolder({ url: new URL(`http://127.0.0.1:${port}/falla`), userAgent: "x", cookies: [], dir }),
        (err: unknown) => err instanceof DownloadError && /404/.test(err.message),
      );
      const leftovers = readdirSync(dir).filter((n) => n.startsWith(".lemo-"));
      assert.deepEqual(leftovers, []);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// ---------- Resultado ----------

if (failures.length > 0) {
  console.error(`Fallan ${failures.length} de ${passed + failures.length} pruebas:`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exitCode = 1;
} else {
  console.log(`Todas las pruebas de descargas del navegador pasan (${passed}).`);
}
