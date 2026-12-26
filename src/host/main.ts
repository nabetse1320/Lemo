// CLI de Lemo Host: `lemo-host [serve|pair|devices|revoke <id>|tools|screen|brain|info|--help]`.
import { randomBytes } from "node:crypto";
import { userInfo } from "node:os";
import { join } from "node:path";
import { formatPairCode, generatePairCode, DeviceStore, savePairCode } from "./pairing";
import {
  initHost,
  lanAddresses,
  readScreenSettings,
  readToolsEnabled,
  setScreenEnabled,
  setToolsEnabled,
  type HostContext,
} from "./setup";
import { startServer, vncInfo } from "./server";
import { Brain } from "./brain/brain";
import { TaskScheduler } from "./tasks/scheduler";
import { BrainConfigStore, canAuthenticate, chatGPTOf } from "./brain/config";
import { getProvider } from "../shared/types";
import { probeDisplay, ScreenController } from "./screen";
import { HostBrowser } from "./browser";
import { ScreenStreamer } from "./screen-stream";
import { FcmSender, readFcmKey } from "./push/fcm";
import { PushHub } from "./push/hub";
import { countStored, HostStorage } from "./storage";
import { requireToolsEnabled, startTrashPurge, workspaceDir } from "./tools";
import { HOST_VERSION, log } from "./util";
import { MAIN_ID, MAIN_TITLE } from "../shared/main-thread";
import {
  HOST_PROTOCOL_VERSION,
  type BrainStatus,
} from "../shared/host-protocol";

/** Estado del cerebro sin servicio en marcha (lo usan `info` y `brain status`): lee brain.json. */
function readBrainStatus(ctx: HostContext): BrainStatus {
  const config = new BrainConfigStore(join(ctx.paths.home, "brain.json"), ctx.key, () => undefined);
  config.load();
  const settings = config.effectiveSettings();
  const provider = settings.provider;
  const configured = canAuthenticate(config, provider);
  const account = chatGPTOf(config.snapshot().connections[provider])?.account;
  return {
    configured,
    provider,
    model: settings.providers[provider].model,
    ...(account ? { account } : {}),
    ...(configured ? {} : { reason: `Conecta el portátil a ${getProvider(provider).label} desde Lemo en tu PC.` }),
    busy: [],
    approvals: [],
  };
}

/** Línea de estado para el arranque y `info`. */
function describeBrain(status: BrainStatus): string {
  if (!status.configured) return status.reason ? `Cerebro: sin conectar. ${status.reason}` : "Cerebro: sin conectar.";
  const who = status.provider === "chatgpt" ? "ChatGPT" : status.provider;
  return `Cerebro: conectado a ${who} (${status.model}).`;
}

const HELP = `Lemo Host ${HOST_VERSION}: guarda las conversaciones y recuerdos de Lemo en este equipo.

Uso: lemo-host [comando]

Comandos:
  serve            Arranca el servidor (es lo que hace si no pones comando).
  pair             Genera un código de emparejamiento válido 10 minutos.
  devices          Lista los dispositivos emparejados.
  revoke <id>      Revoca un dispositivo emparejado.
  info             Muestra la configuración y cuántos datos hay guardados.
  tools on|off|status
                   Activa o desactiva que los equipos emparejados usen archivos y comandos.
  screen on|off|status
                   Activa o desactiva que los equipos emparejados vean la pantalla y usen el ratón y el teclado.
  push status|test Avisos al móvil por FCM: si hay clave de Firebase y móviles registrados, o manda uno de prueba.
  brain status     Muestra si el cerebro (la IA de Lemo) está conectado. No muestra claves ni tokens.
  VNC              Escritorio remoto: x11vnc en 127.0.0.1:5900 (vncPort en config.json); usa «screen on».
  --help           Muestra esta ayuda.

Variables de entorno:
  LEMO_HOST_HOME   Carpeta de datos (por defecto ~/.lemo-host).
  LEMO_HOST_PORT   Puerto de escucha (por defecto 47821).
`;

const COMMANDS = ["serve", "pair", "devices", "revoke", "info", "tools", "screen", "brain", "push"] as const;

function fmtDate(ms: number): string {
  return new Date(ms).toLocaleString("es-ES", { dateStyle: "short", timeStyle: "short" });
}

function fmtTime(ms: number): string {
  return new Date(ms).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
}

function createPush(ctx: HostContext, devices: DeviceStore, titleOf: (sessionId: string) => string): PushHub {
  return new PushHub({
    file: ctx.paths.push,
    key: ctx.key,
    sender: new FcmSender({ keyPath: ctx.paths.fcmKey, log }),
    paired: () => devices.list().map((d) => d.id),
    titleOf,
    log,
  });
}

async function cmdServe(ctx: HostContext): Promise<void> {
  const storage = await HostStorage.open(ctx.paths, ctx.key);
  const devices = new DeviceStore(ctx.paths);
  const screen = new ScreenController({
    tmpDir: join(ctx.paths.home, "tmp"),
    readSettings: () => readScreenSettings(ctx.paths),
  });
  const streams = new ScreenStreamer(screen);
  const browser = new HostBrowser({ paths: ctx.paths, log });
  // Token interno del cerebro: solo lo conocen este proceso y el cerebro; no se guarda en disco.
  const internalToken = randomBytes(32).toString("base64url");
  const brain = new Brain({
    linuxUI: process.platform === "linux" ? (key, signal) => screen.accessible(key, signal) : undefined,
    paths: ctx.paths,
    storage,
    hostName: ctx.config.hostName,
    port: ctx.port,
    certPem: ctx.tls.cert,
    fingerprint256: ctx.fingerprint,
    internalToken,
    key: ctx.key,
    log,
  });
  // Tareas programadas: el planificador ejecuta las vencidas en el cerebro (ver tasks/scheduler.ts).
  const scheduler = new TaskScheduler({ store: brain.taskStore, runner: brain, log, runs: brain.taskRuns, watcher: brain.taskWatcher });
  brain.attachScheduler(scheduler);
  const push = createPush(ctx, devices, (sessionId) => {
    if (sessionId === MAIN_ID) return MAIN_TITLE;
    const bot = storage.bots.get(sessionId);
    if (bot) return bot.name;
    const session = sessionId === "" ? undefined : storage.collection("sessions").get(sessionId);
    return session && "title" in session ? session.title : "";
  });
  brain.events.subscribe(undefined, undefined, (env) => push.observe(env));
  const server = await startServer({ ctx, storage, devices, screen, streams, browser, brain, push, internalToken });
  storage.startPurgeTimer();
  try { brain.recoverPending(); } catch { log("No se pudo recuperar el trabajo pendiente."); }
  scheduler.start();
  const stopTrashPurge = startTrashPurge(ctx.paths);
  log(`Lemo Host «${ctx.config.hostName}» escuchando en https://0.0.0.0:${ctx.port}.`);
  log(`Huella del certificado: ${ctx.fingerprint}`);
  log(readToolsEnabled(ctx.paths) ? "Herramientas de archivos y comandos: activadas." : "Herramientas de archivos y comandos: desactivadas.");
  log(readScreenSettings(ctx.paths).enabled ? "Pantalla: activada." : "Pantalla: desactivada.");
  log(describeBrain(brain.status()));
  log(readFcmKey(ctx.paths.fcmKey) ? "Avisos por FCM: activados." : "Avisos por FCM: sin clave de Firebase.");

  const stop = (signal: string): void => {
    log(`Señal ${signal} recibida: parando.`);
    scheduler.stop();
    push.dispose();
    brain.dispose();
    browser.dispose();
    screen.dispose();
    // Mata ffmpeg y cierra las vistas abiertas; si no, server.close esperaría por ellas.
    streams.dispose();
    storage.stop();
    stopTrashPurge();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));
}

async function cmdPair(ctx: HostContext): Promise<void> {
  const code = generatePairCode();
  const expiresAt = await savePairCode(ctx.paths, code);
  const addresses = lanAddresses().map((ip) => `${ip}:${ctx.port}`);

  const lines = [
    "",
    `Código de emparejamiento: ${formatPairCode(code)}`,
    `Caduca a las ${fmtTime(expiresAt)} (dentro de 10 minutos). Sirve una sola vez.`,
    "",
    "En Lemo (Ajustes → Dispositivos → Portátil) escribe una de estas direcciones:",
    ...(addresses.length > 0
      ? addresses.map((a) => `  ${a}`)
      : [`  localhost:${ctx.port}  (solo funciona desde este mismo equipo)`]),
    "",
    `Huella del certificado (SHA-256): ${ctx.fingerprint}`,
    "Lemo te la mostrará al emparejar: deben coincidir.",
    "",
    "El servidor tiene que estar en marcha para completar el emparejamiento.",
    "",
  ];
  console.log(lines.join("\n"));
}

async function cmdDevices(ctx: HostContext): Promise<void> {
  const list = new DeviceStore(ctx.paths).list();
  if (list.length === 0) {
    console.log("No hay dispositivos emparejados.");
    return;
  }
  const rows = list.map((d) => [d.id, d.name, fmtDate(d.createdAt), fmtDate(d.lastSeenAt)]);
  const header = ["ID", "Nombre", "Emparejado", "Última conexión"];
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const fmt = (cols: string[]): string => cols.map((c, i) => c.padEnd(widths[i])).join("  ");
  console.log(fmt(header));
  for (const r of rows) console.log(fmt(r));
}

async function cmdRevoke(ctx: HostContext, id: string | undefined): Promise<number> {
  if (!id) {
    console.error("Uso: lemo-host revoke <id>   (los ids salen con «lemo-host devices»)");
    return 2;
  }
  const removed = await new DeviceStore(ctx.paths).remove(id);
  if (!removed) {
    console.error(`No hay ningún dispositivo con id ${id}. Mira los ids con «lemo-host devices».`);
    return 1;
  }
  console.log(`Dispositivo ${id} revocado. Ya no podrá sincronizar con este host.`);
  return 0;
}

async function cmdTools(ctx: HostContext, action: string | undefined): Promise<number> {
  const user = userInfo().username;
  switch (action) {
    case "on": {
      await setToolsEnabled(ctx.paths, true);
      const workspace = requireToolsEnabled(ctx.paths);
      console.log(
        [
          `Los equipos emparejados podrán leer y escribir archivos y ejecutar comandos como ${user}.`,
          `Carpeta de trabajo: ${workspace}`,
          "Surte efecto al momento; no hace falta reiniciar el servidor.",
        ].join("\n"),
      );
      return 0;
    }
    case "off":
      await setToolsEnabled(ctx.paths, false);
      console.log("Herramientas desactivadas. Los equipos emparejados ya no podrán usar archivos ni comandos.");
      return 0;
    case "status":
      console.log(
        [
          `Herramientas:         ${readToolsEnabled(ctx.paths) ? "activadas" : "desactivadas"}`,
          `Carpeta de trabajo:   ${workspaceDir()}`,
        ].join("\n"),
      );
      return 0;
    default:
      console.error("Uso: lemo-host tools on|off|status");
      return 2;
  }
}

async function cmdScreen(ctx: HostContext, action: string | undefined): Promise<number> {
  const user = userInfo().username;
  switch (action) {
    case "on": {
      await setScreenEnabled(ctx.paths, true);
      console.log(`Los equipos emparejados podrán ver esta pantalla y usar el ratón y el teclado como ${user}.`);
      const probe = await probeDisplay(readScreenSettings(ctx.paths));
      if (!probe.available) console.log(`Ahora mismo no se puede usar la pantalla: ${probe.reason}`);
      return 0;
    }
    case "off":
      await setScreenEnabled(ctx.paths, false);
      console.log("Pantalla desactivada. Los equipos emparejados ya no podrán verla ni usar el ratón y el teclado.");
      return 0;
    case "status": {
      const settings = readScreenSettings(ctx.paths);
      const probe = await probeDisplay(settings);
      console.log(
        [
          `Pantalla:             ${settings.enabled ? "activada" : "desactivada"}`,
          `Pantalla X:           ${settings.display}`,
          `Autorización X:       ${settings.xauthority}`,
          `Disponible ahora:     ${probe.available ? `sí (${probe.width}x${probe.height})` : `no: ${probe.reason}`}`,
        ].join("\n"),
      );
      return 0;
    }
    default:
      console.error("Uso: lemo-host screen on|off|status");
      return 2;
  }
}

async function cmdBrain(ctx: HostContext, action: string | undefined): Promise<number> {
  if (action !== "status") {
    console.error("Uso: lemo-host brain status");
    return 2;
  }
  const s = readBrainStatus(ctx);
  console.log(
    [
      `Conectado:            ${s.configured ? "sí" : "no"}`,
      `Proveedor:            ${s.provider || "ninguno"}`,
      `Modelo:               ${s.model || "ninguno"}`,
      `Cuenta:               ${s.account ?? "ninguna"}`,
      `Motivo:               ${s.reason ?? "ninguno"}`,
      `Respondiendo ahora:   ${s.busy.length}`,
      `Permisos pendientes:  ${s.approvals.length}`,
    ].join("\n"),
  );
  return 0;
}

async function cmdPush(ctx: HostContext, action: string | undefined): Promise<number> {
  if (action !== "status" && action !== "test") {
    console.error("Uso: lemo-host push status|test");
    return 2;
  }
  const devices = new DeviceStore(ctx.paths);
  const push = createPush(ctx, devices, () => "");
  const names = new Map(devices.list().map((d) => [d.id, d.name]));
  const configured = readFcmKey(ctx.paths.fcmKey) !== null;
  const targets = push.targets();
  if (action === "status" || !configured || targets.length === 0) {
    console.log(
      [
        `Clave de Firebase:    ${configured ? "sí" : `no (se espera en ${ctx.paths.fcmKey})`}`,
        `Móviles registrados:  ${targets.map((id) => names.get(id) ?? id).join(", ") || "ninguno"}`,
      ].join("\n"),
    );
    return action === "status" ? 0 : 1;
  }
  let ok = true;
  for (const { deviceId, result } of await push.test()) {
    ok &&= result === "sent";
    console.log(`${names.get(deviceId) ?? deviceId}: ${result === "sent" ? "enviado" : result === "gone" ? "ese móvil ya no admite avisos" : "no se pudo enviar"}`);
  }
  return ok ? 0 : 1;
}

async function cmdInfo(ctx: HostContext): Promise<void> {
  const counts = await countStored(ctx.paths, ctx.key);
  const devices = new DeviceStore(ctx.paths).list().length;
  const screen = readScreenSettings(ctx.paths);
  const probe = await probeDisplay(screen);
  const vnc = await vncInfo(ctx.paths);
  console.log(
    [
      `Nombre del host:      ${ctx.config.hostName}`,
      `Id del host:          ${ctx.config.hostId}`,
      `Puerto:               ${ctx.port}`,
      `Carpeta de datos:     ${ctx.paths.home}`,
      `Huella del certificado: ${ctx.fingerprint}`,
      `Versión:              ${HOST_VERSION} (protocolo ${HOST_PROTOCOL_VERSION})`,
      `Conversaciones:       ${counts.sessions}`,
      `Recuerdos:            ${counts.memories ?? "no se pueden leer"}`,
      `Dispositivos:         ${devices}`,
      `Herramientas:         ${readToolsEnabled(ctx.paths) ? "activadas" : "desactivadas"}`,
      `Carpeta de trabajo:   ${workspaceDir()}`,
      `Pantalla:             ${screen.enabled ? "activada" : "desactivada"} (${screen.display}, ${probe.available ? "disponible" : `no disponible: ${probe.reason}`})`,
      `Escritorio remoto (VNC): ${vnc.available ? `disponible en 127.0.0.1:${vnc.port}` : vnc.reason}`,
      describeBrain(readBrainStatus(ctx)),
    ].join("\n"),
  );
}

async function main(argv: string[]): Promise<number> {
  const command = argv[0] ?? "serve";
  if (command === "--help" || command === "-h" || command === "help") {
    console.log(HELP);
    return 0;
  }
  if (!(COMMANDS as readonly string[]).includes(command)) {
    console.error(`Comando desconocido: ${command}\n`);
    console.error(HELP);
    return 2;
  }

  const ctx = await initHost();
  switch (command) {
    case "serve":
      await cmdServe(ctx);
      return 0;
    case "pair":
      await cmdPair(ctx);
      return 0;
    case "devices":
      await cmdDevices(ctx);
      return 0;
    case "revoke":
      return cmdRevoke(ctx, argv[1]);
    case "info":
      await cmdInfo(ctx);
      return 0;
    case "tools":
      return cmdTools(ctx, argv[1]);
    case "screen":
      return cmdScreen(ctx, argv[1]);
    case "brain":
      return cmdBrain(ctx, argv[1]);
    case "push":
      return cmdPush(ctx, argv[1]);
  }
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code !== 0) process.exitCode = code;
  },
  (err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${msg}`);
    process.exitCode = 1;
  },
);
