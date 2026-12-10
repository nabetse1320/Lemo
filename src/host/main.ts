// CLI de Lemo Host: `lemo-host [serve|pair|devices|revoke <id>|info|--help]`.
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
import { startServer } from "./server";
import { probeDisplay, ScreenController } from "./screen";
import { countStored, HostStorage } from "./storage";
import { requireToolsEnabled, startTrashPurge, workspaceDir } from "./tools";
import { HOST_VERSION, log } from "./util";
import { HOST_PROTOCOL_VERSION } from "../shared/host-protocol";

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
  --help           Muestra esta ayuda.

Variables de entorno:
  LEMO_HOST_HOME   Carpeta de datos (por defecto ~/.lemo-host).
  LEMO_HOST_PORT   Puerto de escucha (por defecto 47821).
`;

const COMMANDS = ["serve", "pair", "devices", "revoke", "info", "tools", "screen"] as const;

function fmtDate(ms: number): string {
  return new Date(ms).toLocaleString("es-ES", { dateStyle: "short", timeStyle: "short" });
}

function fmtTime(ms: number): string {
  return new Date(ms).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
}

async function cmdServe(ctx: HostContext): Promise<void> {
  const storage = await HostStorage.open(ctx.paths, ctx.key);
  const devices = new DeviceStore(ctx.paths);
  const screen = new ScreenController({
    tmpDir: join(ctx.paths.home, "tmp"),
    readSettings: () => readScreenSettings(ctx.paths),
  });
  const server = await startServer({ ctx, storage, devices, screen });
  storage.startPurgeTimer();
  const stopTrashPurge = startTrashPurge(ctx.paths);
  log(`Lemo Host «${ctx.config.hostName}» escuchando en https://0.0.0.0:${ctx.port}.`);
  log(`Huella del certificado: ${ctx.fingerprint}`);
  log(readToolsEnabled(ctx.paths) ? "Herramientas de archivos y comandos: activadas." : "Herramientas de archivos y comandos: desactivadas.");
  log(readScreenSettings(ctx.paths).enabled ? "Pantalla: activada." : "Pantalla: desactivada.");

  const stop = (signal: string): void => {
    log(`Señal ${signal} recibida: parando.`);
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
    "En Lemo (Ajustes → Memoria → Dónde se guardan) escribe una de estas direcciones:",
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

async function cmdInfo(ctx: HostContext): Promise<void> {
  const counts = await countStored(ctx.paths, ctx.key);
  const devices = new DeviceStore(ctx.paths).list().length;
  const screen = readScreenSettings(ctx.paths);
  const probe = await probeDisplay(screen);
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
