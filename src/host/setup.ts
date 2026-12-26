// Configuración, clave de cifrado y certificado TLS de Lemo Host. Todo vive en la carpeta de datos.
import { X509Certificate, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir, hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import { generate } from "selfsigned";
import { HOST_DEFAULT_PORT, SCREEN_STREAM_MAX_FPS, VNC_DEFAULT_PORT } from "../shared/host-protocol";
import { dataHome, ensureDir, isRecord, isNotFound, log, writeFileAtomic } from "./util";

export interface HostConfig {
  hostId: string;
  hostName: string;
  port: number;
  /** Herramientas de archivos y comandos activadas («lemo-host tools on»). Por defecto, no. */
  tools: boolean;
}

export interface HostPaths {
  home: string;
  config: string;
  key: string;
  tlsDir: string;
  keyPem: string;
  certPem: string;
  pairCode: string;
  devices: string;
  dataDir: string;
  sessionsDir: string;
  memories: string;
  diary: string;
  bots: string;
  botDiary: string;
  groups: string;
  groupDiary: string;
  /** Móviles registrados para avisos por FCM (cifrado). */
  push: string;
  /** Clave de la cuenta de servicio de Firebase, si se puso. */
  fcmKey: string;
}

export interface HostContext {
  paths: HostPaths;
  config: HostConfig;
  /** Puerto efectivo (LEMO_HOST_PORT si está definido; si no, el de config.json). */
  port: number;
  /** Clave de 32 bytes para cifrar los datos en reposo. */
  key: Buffer;
  tls: { key: string; cert: string };
  /** Huella SHA-256 del certificado, formato "AB:CD:…". */
  fingerprint: string;
}

export function hostPaths(home: string = dataHome()): HostPaths {
  const dataDir = join(home, "data");
  return {
    home,
    config: join(home, "config.json"),
    key: join(home, "key.bin"),
    tlsDir: join(home, "tls"),
    keyPem: join(home, "tls", "key.pem"),
    certPem: join(home, "tls", "cert.pem"),
    pairCode: join(home, "pair-code.json"),
    devices: join(home, "devices.json"),
    dataDir,
    sessionsDir: join(dataDir, "sessions"),
    memories: join(dataDir, "memories.json"),
    diary: join(dataDir, "diary.json"),
    bots: join(dataDir, "bots.json"),
    botDiary: join(dataDir, "bot-diary.json"),
    groups: join(dataDir, "groups.json"),
    groupDiary: join(dataDir, "group-diary.json"),
    push: join(home, "push.json"),
    fcmKey: join(home, "fcm-key.json"),
  };
}

/** Puerto de escucha: LEMO_HOST_PORT tiene prioridad sobre config.json. */
export function effectivePort(configPort: number): number {
  const raw = process.env.LEMO_HOST_PORT?.trim();
  if (!raw) return configPort;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error("LEMO_HOST_PORT debe ser un número de puerto entre 1 y 65535.");
  }
  return n;
}

/** Direcciones IPv4 de la red local (no internas). */
export function lanAddresses(): string[] {
  const out = new Set<string>();
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      const fam = a.family as unknown;
      if ((fam === "IPv4" || fam === 4) && !a.internal) out.add(a.address);
    }
  }
  // Primero las de la red de casa (más rápidas); las de Tailscale (100.64.0.0/10) al final.
  return [...out].sort((a, b) => Number(isTailscaleIp(a)) - Number(isTailscaleIp(b)));
}

/** true si la IPv4 es del rango CGNAT que usa Tailscale (100.64.0.0/10). */
export function isTailscaleIp(ip: string): boolean {
  const m = /^100\.(\d+)\./.exec(ip);
  return !!m && Number(m[1]) >= 64 && Number(m[1]) <= 127;
}

function readOptional(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    if (isNotFound(err)) return undefined;
    throw err;
  }
}

function loadConfig(path: string): HostConfig | undefined {
  const text = readOptional(path);
  if (text === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (
    !isRecord(parsed) ||
    typeof parsed.hostId !== "string" ||
    typeof parsed.hostName !== "string" ||
    typeof parsed.port !== "number"
  ) {
    throw new Error("config.json no es válido. Revísalo a mano: no se regenera para no perder el id del host.");
  }
  return { hostId: parsed.hostId, hostName: parsed.hostName, port: parsed.port, tools: parsed.tools === true };
}

/** Certificado autofirmado (10 años) con SAN: nombre del equipo, localhost, 127.0.0.1 y las IP locales. */
export async function generateTls(hostName: string): Promise<{ key: string; cert: string }> {
  const now = Date.now();
  const notBefore = new Date(now - 24 * 60 * 60 * 1000); // margen por si el reloj del cliente va desfasado
  const notAfter = new Date(now);
  notAfter.setFullYear(notAfter.getFullYear() + 10);

  // Nada de comas ni signos del DN en el nombre común.
  const cn = hostName.replace(/[,=+<>#;"\\\r\n]/g, " ").trim() || "lemo-host";

  const altNames: Array<{ type: 2; value: string } | { type: 7; ip: string }> = [
    { type: 2, value: "localhost" },
    { type: 7, ip: "127.0.0.1" },
  ];
  if (/^[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})*$/.test(hostName)) {
    altNames.push({ type: 2, value: hostName });
  }
  for (const ip of lanAddresses()) altNames.push({ type: 7, ip });

  const result = await generate([{ name: "commonName", value: `Lemo Host ${cn}` }], {
    keyType: "ec",
    curve: "P-256",
    algorithm: "sha256",
    notBeforeDate: notBefore,
    notAfterDate: notAfter,
    extensions: [
      { name: "basicConstraints", cA: false, critical: true },
      { name: "keyUsage", digitalSignature: true, critical: true },
      { name: "extKeyUsage", serverAuth: true, clientAuth: true },
      { name: "subjectAltName", altNames },
    ],
  });
  return { key: result.private, cert: result.cert };
}

/** Prepara la carpeta de datos (config, clave y certificado) si falta algo. Es idempotente. */
export async function initHost(home: string = dataHome()): Promise<HostContext> {
  const paths = hostPaths(home);
  ensureDir(paths.home);
  ensureDir(paths.tlsDir);
  ensureDir(paths.dataDir);

  let config = loadConfig(paths.config);
  if (!config) {
    config = { hostId: randomUUID(), hostName: hostname() || "lemo-host", port: HOST_DEFAULT_PORT, tools: false };
    await writeFileAtomic(paths.config, JSON.stringify(config, null, 2) + "\n");
    log(`Configuración creada para «${config.hostName}».`);
  }

  let key: Buffer;
  if (existsSync(paths.key)) {
    key = readFileSync(paths.key);
    if (key.length !== 32) {
      throw new Error("La clave de cifrado (key.bin) no es válida. No se pueden leer los datos guardados.");
    }
  } else {
    key = randomBytes(32);
    await writeFileAtomic(paths.key, key);
    log("Clave de cifrado creada.");
  }

  let keyPem = readOptional(paths.keyPem);
  let certPem = readOptional(paths.certPem);
  if (keyPem === undefined || certPem === undefined) {
    const created = await generateTls(config.hostName);
    await writeFileAtomic(paths.keyPem, created.key);
    await writeFileAtomic(paths.certPem, created.cert);
    keyPem = created.key;
    certPem = created.cert;
    log("Certificado TLS generado.");
  }

  return {
    paths,
    config,
    port: effectivePort(config.port),
    key,
    tls: { key: keyPem, cert: certPem },
    fingerprint: new X509Certificate(certPem).fingerprint256,
  };
}

/** Lee `tools` de config.json en cada llamada (el servidor no hace falta reiniciarlo). Sin fichero o no válido → false. */
export function readToolsEnabled(paths: HostPaths): boolean {
  try {
    const text = readOptional(paths.config);
    if (text === undefined) return false;
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) && parsed.tools === true;
  } catch {
    return false;
  }
}

/** Cambia `tools` en config.json conservando el resto de campos. */
export async function setToolsEnabled(paths: HostPaths, enabled: boolean): Promise<void> {
  const text = readOptional(paths.config);
  const parsed: unknown = text === undefined ? undefined : JSON.parse(text);
  if (!isRecord(parsed)) throw new Error("config.json no es válido.");
  parsed.tools = enabled;
  await writeFileAtomic(paths.config, JSON.stringify(parsed, null, 2) + "\n");
}

/** Pantalla del host (Fase 3): ajustes que se leen en cada petición. */
export interface ScreenSettings {
  enabled: boolean;
  /** Pantalla X11 (por defecto ":0"). */
  display: string;
  /** Archivo de autorización de X (por defecto ~/.Xauthority). */
  xauthority: string;
}

export const DEFAULT_SCREEN_DISPLAY = ":0";

/** Lee `screen`, `display` y `xauthority` de config.json en cada llamada. Sin fichero o no válido → desactivada. */
export function readScreenSettings(paths: HostPaths): ScreenSettings {
  let parsed: unknown;
  try {
    const text = readOptional(paths.config);
    parsed = text === undefined ? undefined : JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  const obj = isRecord(parsed) ? parsed : {};
  const display = typeof obj.display === "string" ? obj.display.trim() : "";
  const xauth = typeof obj.xauthority === "string" ? obj.xauthority.trim() : "";
  return {
    enabled: obj.screen === true,
    display: /^[A-Za-z0-9.:_-]{1,64}$/.test(display) ? display : DEFAULT_SCREEN_DISPLAY,
    xauthority: xauth === "" ? join(homedir(), ".Xauthority") : xauth.replace(/^~(?=\/|$)/, homedir()),
  };
}

/** Máximo de fotogramas por segundo de la pantalla en directo: `screenFps` de config.json (1–10). */
export function readScreenFps(paths: HostPaths): number {
  try {
    const text = readOptional(paths.config);
    const parsed: unknown = text === undefined ? undefined : JSON.parse(text);
    const fps = isRecord(parsed) ? parsed.screenFps : undefined;
    return typeof fps === "number" && Number.isInteger(fps) && fps >= 1 && fps <= SCREEN_STREAM_MAX_FPS
      ? fps
      : SCREEN_STREAM_MAX_FPS;
  } catch {
    return SCREEN_STREAM_MAX_FPS;
  }
}

/** Puerto del servidor VNC local (x11vnc en 127.0.0.1). Lee `vncPort` de config.json en cada llamada; no válido → 5900. */
export function readVncPort(paths: HostPaths): number {
  try {
    const text = readOptional(paths.config);
    const parsed: unknown = text === undefined ? undefined : JSON.parse(text);
    const port = isRecord(parsed) ? parsed.vncPort : undefined;
    return typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535 ? port : VNC_DEFAULT_PORT;
  } catch {
    return VNC_DEFAULT_PORT;
  }
}

/** Cambia `screen` en config.json conservando el resto de campos. */
export async function setScreenEnabled(paths: HostPaths, enabled: boolean): Promise<void> {
  const text = readOptional(paths.config);
  const parsed: unknown = text === undefined ? undefined : JSON.parse(text);
  if (!isRecord(parsed)) throw new Error("config.json no es válido.");
  parsed.screen = enabled;
  await writeFileAtomic(paths.config, JSON.stringify(parsed, null, 2) + "\n");
}
