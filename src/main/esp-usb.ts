import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import path from "node:path";
import { createInterface } from "node:readline";
import { BoardChannel, FrameWaiter } from "./board/channel";
import { GestureState, localIP, type FaceGesture } from "./esp-face";

/** Lo primero que llega puede ser viejo (quedó en la placa mientras nadie leía): no cuenta como toque. */
const SETTLE_MS = 500;
const ALIVE_MS = 3000;
const RETRY_MS = 2200;

const HINTS = new Map(Object.entries({
  NOT_FOUND: "No encuentro la placa táctil. Conéctala por USB a este PC.",
  OTHER: "Hay una placa por USB, pero no tiene el firmware táctil de Lemo.",
  BUSY: "Otro programa está usando la placa táctil. Ciérralo para continuar.",
  LOST: "Placa táctil desconectada. Reconectando…",
}));

/** Estado de una línea de la placa: «1 <toques> <dobles> <mantenido>». null si no es válida. */
export function parseTouch(line: string): { singles: number; doubles: number; held: boolean } | null {
  const m = /^DATA 1 (\d{1,5}) (\d{1,5}) ([01])$/.exec(line);
  if (!m) return null;
  const [singles, doubles] = [Number(m[1]), Number(m[2])];
  return singles > 0xffff || doubles > 0xffff ? null : { singles, doubles, held: m[3] === "1" };
}

/** Radios de la placa, según su línea LEMO-RED. `print` es la huella de su clave; "" si no está preparada. */
export interface BoardNet { print: string; turn: string; state: string; ip: string }

export function parseNet(line: string): BoardNet | null {
  const m = /^NET 1 [0-9a-f]{12} ([0-9a-f]{8}|-) ([0-9a-f]{1,8}) (apagado|buscando|ok|fallo:\d{1,3}) (\S{1,15})$/.exec(line);
  if (!m) return null;
  return { print: m[1] === "-" ? "" : m[1], turn: m[2], state: m[3], ip: localIP(m[4]) ? m[4] : "" };
}

export function keyPrint(key: string): string {
  return createHmac("sha256", key).update("LEMO-HUELLA").digest("hex").slice(0, 8);
}

/** Motivo de un fallo del Wi-Fi (códigos de desconexión de Espressif). */
export function wifiFailure(state: string): string {
  const code = Number(state.split(":")[1]);
  if (code === 201) return "La placa no encuentra esa red. Revisa el nombre exacto y que sea de 2,4 GHz.";
  if ([2, 15, 202, 204].includes(code)) return "La red no aceptó a la placa. Revisa la contraseña del Wi-Fi.";
  if ([210, 211].includes(code)) return "La placa no admite la seguridad de esa red (prueba con WPA2).";
  return code ? `La placa no pudo entrar en el Wi-Fi (código ${code}).` : "La placa no consiguió entrar en el Wi-Fi a tiempo.";
}

const PREPARE_MS = 30_000;
/** Un mismo fallo se da por bueno pasado este tiempo: al principio puede ser pasajero. */
const FAILURE_MS = 10_000;

// Touch board plugged into this PC (firmware/esp-tactil). No key: whoever holds the cable is in the room.
export function connectUsb(gesture: (kind: FaceGesture) => void, voice: (pressed: boolean, renew: boolean) => void,
    executable = path.join(__dirname, "esp-usb.exe"), args: string[] = [], news?: () => void) {
  const waiter = new FrameWaiter();
  const gestures = new GestureState(gesture, voice, ALIVE_MS);
  let proc: ChildProcessWithoutNullStreams | undefined;
  let closed = false;
  let readyAt = Infinity;
  let nextTry = 0;
  let hint = "Buscando la placa táctil…";
  let net: BoardNet | undefined;
  let preparing: ((state?: BoardNet) => void) | undefined;

  function lost() {
    readyAt = Infinity;
    net = undefined;
    preparing?.();
    waiter.resolve();
    gestures.disconnect();
  }

  function shutdown() {
    const child = proc;
    proc = undefined;
    nextTry = performance.now() + RETRY_MS;
    lost();
    if (child && child.exitCode === null && !child.killed) child.kill();
  }

  function search() {
    const child = spawn(executable, args, { windowsHide: true, stdio: "pipe" });
    proc = child;
    child.stderr.resume();
    const failed = () => {
      if (proc !== child) return;
      hint = "No se pudo leer la placa táctil. Reintentando…";
      shutdown();
    };
    child.once("error", failed);
    child.once("close", failed);
    child.stdin.on("error", failed);
    createInterface({ input: child.stdout }).on("line", line => {
      if (proc !== child || closed) return;
      const now = performance.now();
      if (line === "READY") {
        lost();
        readyAt = now;
        return;
      }
      if (HINTS.has(line)) {
        hint = HINTS.get(line)!;
        lost();
        return;
      }
      if (line.startsWith("FRAME ")) return waiter.resolve(Buffer.from(line.slice(6), "base64"));
      if (line === "NEWS") return news?.();
      const radios = parseNet(line);
      if (radios) {
        net = radios;
        preparing?.(radios);
        return;
      }
      const touch = parseTouch(line);
      if (touch && now-readyAt >= SETTLE_MS) gestures.observe(now, touch);
    });
  }

  const timer = setInterval(() => {
    const now = performance.now();
    gestures.expire(now);
    if (!proc && now >= nextTry) search();
  }, 180);
  const channel = new BoardChannel({
    chunk: 600,
    exchange(frame) {
      const child = proc;
      if (closed || !child || !gestures.connected(performance.now())) return Promise.resolve(undefined);
      const reply = waiter.expect(700);
      child.stdin.write(`LEMO-TRAMA ${frame.toString("base64")}\n`);
      return reply;
    },
  });
  return {
    channel,
    connected: () => gestures.connected(performance.now()),
    status: () => gestures.connected(performance.now()) ? "Conectado a la placa táctil por USB" : hint,
    stop: () => gestures.stop(),
    /** Radios de la placa si tiene esta clave. */
    net: (key: string) => net && key && net.print === keyPrint(key) ? net : undefined,
    /**
     * Pasa por el cable la clave y, si hay, la red Wi-Fi. Resuelve con la IP ("" si solo es Bluetooth) cuando la
     * placa confirma. La contraseña no se guarda en el PC ni se registra.
     */
    prepare(key: string, ssid: string, password: string): Promise<string> {
      const child = proc;
      if (!child || !gestures.connected(performance.now())) return Promise.reject(new Error("Conecta antes la placa por USB."));
      if (!net) return Promise.reject(new Error("La placa tiene un firmware anterior, solo para USB. Vuelve a grabarla."));
      if (preparing) return Promise.reject(new Error("Ya se está preparando."));
      const turn = randomBytes(4).toString("hex");
      const pack = (text: string) => text ? Buffer.from(text, "utf8").toString("base64") : "-";
      return new Promise((resolve, reject) => {
        let failing: string | undefined;
        let since = 0;
        const end = (err?: string, ip = "") => {
          clearTimeout(timeout);
          preparing = undefined;
          if (err) reject(new Error(err));
          else resolve(ip);
        };
        const timeout = setTimeout(() => end(net?.turn === turn ? wifiFailure(net.state) : "La placa no respondió. Desenchúfala y vuelve a probar."), PREPARE_MS);
        preparing = state => {
          if (!state) return end("Se perdió la conexión con la placa.");
          if (state.turn !== turn || state.print !== keyPrint(key)) return;
          if (!ssid || (state.state === "ok" && state.ip)) return end(undefined, ssid ? state.ip : "");
          if (!state.state.startsWith("fallo")) { failing = undefined; return; }
          if (failing !== state.state) { failing = state.state; since = performance.now(); }
          else if (performance.now()-since >= FAILURE_MS) end(wifiFailure(failing));
        };
        child.stdin.write(`LEMO-CONFIG 1 ${turn} ${key} ${pack(ssid)} ${pack(ssid && password)}\n`);
      });
    },
    close() {
      closed = true;
      clearInterval(timer);
      shutdown();
    },
  };
}
