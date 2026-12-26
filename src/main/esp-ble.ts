import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import { BoardChannel } from "./board/channel";
import { FaceSession, type FaceGesture } from "./esp-face";

// One request in flight. The native process only moves opaque signed frames.
export function connectBluetooth(key: string, state: () => number, gesture: (kind: FaceGesture) => void,
    voice: (pressed: boolean, renew: boolean) => void,
    executable = path.join(__dirname, "esp-ble.exe"), args: string[] = [], news?: () => void) {
  const session = new FaceSession("BLE:" + key, gesture, voice, news);
  let proc: ChildProcessWithoutNullStreams | undefined;
  let closed = false;
  let ready = false;
  let pending = false;
  let asked = -Infinity;
  /** Trama del canal: espera su turno y va entre las preguntas de siempre, que mantienen el enlace. */
  let frame: { data: Buffer; sent: boolean; done: (reply?: Buffer) => void } | undefined;
  let progress = 0;
  let nextTry = 0;
  let hint = "Buscando la placa por Bluetooth…";

  function shutdown() {
    const child = proc;
    proc = undefined;
    ready = pending = false;
    frame?.done();
    nextTry = performance.now() + 2200;
    session.disconnect();
    if (child && child.exitCode === null && !child.killed) child.kill();
  }

  function search() {
    const child = spawn(executable, args, { windowsHide: true, stdio: "pipe" });
    proc = child;
    progress = performance.now();
    child.stderr.resume();
    const failed = () => {
      if (proc !== child) return;
      if (ready) hint = "Bluetooth desconectado. Reconectando…";
      shutdown();
    };
    child.once("error", failed);
    child.once("close", failed);
    child.stdin.on("error", failed);
    createInterface({input: child.stdout}).on("line", line => {
      if (proc !== child || closed) return;
      const now = performance.now();
      progress = now;
      if (line === "FOUND") hint = "Conectando con la placa…";
      if (line === "NO_ADAPTER") hint = "Windows no tiene un adaptador Bluetooth LE disponible.";
      if (line === "NOT_FOUND") hint = "No encuentro la placa. Comprueba que tenga corriente y desconecta el teléfono si lo está usando.";
      if (line === "NO_LINK") hint = "No se encontró el servicio de Lemo. Revisa el firmware del ESP32.";
      if (line.startsWith("FAILED")) hint = "Windows no pudo abrir Bluetooth. Reintentando…";
      if (line === "READY") {
        ready = true;
        hint = "Verificando la clave de la placa…";
      }
      if (pending && line.startsWith("DATA ")) {
        pending = false;
        const reply = Buffer.from(line.slice(5), "base64");
        if (frame?.sent) frame.done(reply.length ? reply : undefined);
        else session.receive(now, reply);
        setImmediate(pump);
      }
    });
  }

  function pump() {
    if (closed || !proc || !ready || pending) return;
    const now = performance.now();
    if (frame && !frame.sent && now-asked < 450) {
      pending = frame.sent = true;
      proc.stdin.write(frame.data.toString("base64") + "\n");
    } else if (now-asked >= 180) {
      pending = true;
      asked = now;
      proc.stdin.write(session.query(now, state()).toString("base64") + "\n");
    }
  }

  const timer = setInterval(() => {
    if (closed) return;
    const now = performance.now();
    session.expire(now);
    if (!proc) {
      if (now >= nextTry) search();
      return;
    }
    if (now-progress > (ready ? 3000 : 18000)) {
      hint = "Bluetooth sin respuesta. Reconectando…";
      shutdown();
      return;
    }
    pump();
  }, 60);
  const channel = new BoardChannel({
    chunk: 420,
    exchange(data) {
      if (closed || !ready) return Promise.resolve(undefined);
      return new Promise(resolve => {
        frame = { data, sent: false, done: reply => { frame = undefined; resolve(reply); } };
        pump();
      });
    },
  }, "BLE:" + key);
  return {
    channel,
    connected: () => session.connected(performance.now()),
    status() {
      const status = session.status("la placa por Bluetooth", performance.now());
      return status.startsWith("Esperando") ? hint : status;
    },
    stop: () => session.stop(),
    close() {
      closed = true;
      clearInterval(timer);
      shutdown();
    },
  };
}
